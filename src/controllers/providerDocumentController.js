import mongoose from 'mongoose';
import { Readable } from 'node:stream';
import { v2 as cloudinary } from 'cloudinary';
import { configureCloudinary } from '../config/cloudinary.js';
import { runInTransaction } from '../config/db.js';
import { ProviderDocument } from '../models/ProviderDocument.js';
import { ProviderProfile } from '../models/ProviderProfile.js';
import { AppError } from '../utils/errors.js';

const REQUIRED_DOCUMENT_TYPES = ['cnic_front', 'cnic_back'];
const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'application/pdf']);

function validateProviderId(providerId) {
  if (!mongoose.isObjectIdOrHexString(providerId)) {
    throw new AppError('Invalid provider identifier', 400, 'INVALID_ID');
  }
}

function validateDocumentSignature(file) {
  if (!file?.buffer || file.size > 5 * 1024 * 1024) {
    throw new AppError('Each CNIC document must be 5 MB or smaller', 400, 'DOCUMENT_TOO_LARGE');
  }
  if (!ALLOWED_MIME_TYPES.has(file.mimetype)) {
    throw new AppError('Only JPEG, PNG and PDF documents are allowed', 400, 'INVALID_DOCUMENT_TYPE');
  }

  const bytes = file.buffer;
  const jpeg =
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff;
  const png =
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes.subarray(1, 4).toString('ascii') === 'PNG' &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a;
  const pdf =
    bytes.length >= 5 &&
    bytes.subarray(0, 5).toString('ascii').startsWith('%PDF-');

  if (
    (file.mimetype === 'image/jpeg' && !jpeg) ||
    (file.mimetype === 'image/png' && !png) ||
    (file.mimetype === 'application/pdf' && !pdf)
  ) {
    throw new AppError('Document content does not match the declared file type', 400, 'INVALID_DOCUMENT_SIGNATURE');
  }
}

function serializeMetadata(document) {
  if (!document) return null;
  return {
    documentId: String(document._id),
    documentType: document.documentType,
    status: document.status,
    originalName: document.originalName,
    mimeType: document.mimeType,
    size: document.size,
    submittedAt: document.submittedAt,
    reviewedAt: document.reviewedAt,
    reviewedBy: document.reviewedBy ? String(document.reviewedBy) : null,
  };
}

const defaultStore = {
  runTx: (work) => runInTransaction(work),
  listForProvider: (providerId) =>
    ProviderDocument.find({ providerId }).sort({ submittedAt: -1 }),
  createDocument: (data) => ProviderDocument.create(data),
  findById: (documentId) => ProviderDocument.findById(documentId),
  findPrivateById: (documentId) =>
    ProviderDocument.findById(documentId).select(
      '+cloudinaryPublicId +cloudinaryResourceType +cloudinaryFormat'
    ),
  reviewDocument: (documentId, providerId, status, reviewedBy, session) =>
    ProviderDocument.findOneAndUpdate(
      { _id: documentId, providerId },
      { $set: { status, reviewedAt: new Date(), reviewedBy } },
      { new: true, runValidators: true, session }
    ),
  isProviderVerified: (providerId) =>
    ProviderProfile.exists({ userId: providerId, verificationStatus: 'verified' }),
  latestAcceptedTypes: async (providerId, session) => {
    const query = ProviderDocument.aggregate([
      { $match: { providerId: new mongoose.Types.ObjectId(String(providerId)), documentType: { $in: REQUIRED_DOCUMENT_TYPES } } },
      { $sort: { submittedAt: -1, createdAt: -1 } },
      { $group: { _id: '$documentType', status: { $first: '$status' } } },
    ]);
    if (session) query.session(session);
    const latest = await query;
    return latest.map((item) => item.status === 'accepted' ? item._id : null).filter(Boolean);
  },
  reopenVerifiedProvider: (providerId, session) =>
    ProviderProfile.findOneAndUpdate(
      { userId: providerId, verificationStatus: 'verified' },
      { $set: { verificationStatus: 'pending' } },
      { new: true, runValidators: true, session }
    ),
  countVerified: async () => {
    const verifiedProfiles = await ProviderProfile.find({ verificationStatus: 'verified' }).select('userId');
    const providerIds = verifiedProfiles.map((profile) => profile.userId);
    if (providerIds.length === 0) return 0;
    let count = 0;
    for (const providerId of providerIds) {
      const latest = await ProviderDocument.aggregate([
        { $match: { providerId: new mongoose.Types.ObjectId(String(providerId)), documentType: { $in: REQUIRED_DOCUMENT_TYPES } } },
        { $sort: { submittedAt: -1, createdAt: -1 } },
        { $group: { _id: '$documentType', status: { $first: '$status' } } },
      ]);
      const accepted = latest.filter((item) => item.status === 'accepted').map((item) => item._id);
      if (REQUIRED_DOCUMENT_TYPES.every((type) => accepted.includes(type))) count += 1;
    }
    return count;
  },
};

async function uploadPrivateFile(file) {
  configureCloudinary();
  const resourceType = file.mimetype === 'application/pdf' ? 'raw' : 'image';
  const format = file.mimetype === 'application/pdf' ? 'pdf' : file.mimetype === 'image/png' ? 'png' : 'jpg';

  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder: 'sahulat/provider-documents',
        resource_type: resourceType,
        type: 'authenticated',
        access_mode: 'authenticated',
        format,
        use_filename: false,
        unique_filename: true,
        overwrite: false,
      },
      (error, result) => {
        if (error) return reject(error);
        resolve(result);
      }
    );
    stream.end(file.buffer);
  });
}

export function createProviderDocumentController(store = defaultStore) {
  return {
    async upload(req, res, next) {
      try {
        const files = req.files || {};
        const front = files.cnicFront?.[0];
        const back = files.cnicBack?.[0];
        if (!front || !back) {
          throw new AppError('Both CNIC front and CNIC back documents are required', 400, 'DOCUMENTS_REQUIRED');
        }

        validateDocumentSignature(front);
        validateDocumentSignature(back);

        const [frontUpload, backUpload] = await Promise.all([
          uploadPrivateFile(front),
          uploadPrivateFile(back),
        ]);

        const now = new Date();
        const documents = await Promise.all([
          store.createDocument({
            providerId: req.user._id,
            documentType: 'cnic_front',
            originalName: front.originalname,
            mimeType: front.mimetype,
            size: front.size,
            status: 'pending',
            submittedAt: now,
            cloudinaryPublicId: frontUpload.public_id,
            cloudinaryResourceType: frontUpload.resource_type,
            cloudinaryFormat: frontUpload.format || (front.mimetype === 'application/pdf' ? 'pdf' : front.mimetype === 'image/png' ? 'png' : 'jpg'),
          }),
          store.createDocument({
            providerId: req.user._id,
            documentType: 'cnic_back',
            originalName: back.originalname,
            mimeType: back.mimetype,
            size: back.size,
            status: 'pending',
            submittedAt: now,
            cloudinaryPublicId: backUpload.public_id,
            cloudinaryResourceType: backUpload.resource_type,
            cloudinaryFormat: backUpload.format || (back.mimetype === 'application/pdf' ? 'pdf' : back.mimetype === 'image/png' ? 'png' : 'jpg'),
          }),
        ]);

        return res.status(201).json({
          documents: documents.map(serializeMetadata),
        });
      } catch (error) {
        return next(error);
      }
    },

    async listMine(req, res, next) {
      try {
        const documents = await store.listForProvider(req.user._id);
        return res.status(200).json({ documents: documents.map(serializeMetadata) });
      } catch (error) {
        return next(error);
      }
    },

    async listForAdmin(req, res, next) {
      try {
        validateProviderId(req.params.providerId);
        const documents = await store.listForProvider(req.params.providerId);
        return res.status(200).json({ documents: documents.map(serializeMetadata) });
      } catch (error) {
        return next(error);
      }
    },

    async streamForAdmin(req, res, next) {
      try {
        validateProviderId(req.params.providerId);
        if (!mongoose.isObjectIdOrHexString(req.params.documentId)) {
          throw new AppError('Invalid document identifier', 400, 'INVALID_ID');
        }
        const document = await store.findPrivateById(req.params.documentId);
        if (!document || String(document.providerId) !== String(req.params.providerId)) {
          throw new AppError('Provider document not found', 404, 'DOCUMENT_NOT_FOUND');
        }

        configureCloudinary();
        const expiresAt = Math.floor(Date.now() / 1000) + 60;
        const signedUrl = cloudinary.utils.private_download_url(
          document.cloudinaryPublicId,
          document.cloudinaryFormat,
          {
            resource_type: document.cloudinaryResourceType,
            type: 'authenticated',
            attachment: false,
            expires_at: expiresAt,
          }
        );
        const upstream = await fetch(signedUrl);
        if (!upstream.ok) {
          throw new AppError('Document content could not be retrieved', 502, 'DOCUMENT_CONTENT_UNAVAILABLE');
        }

        res.set({
          'Cache-Control': 'private, no-store',
          'Content-Type': document.mimeType,
          'Content-Disposition': 'inline',
          'X-Content-Type-Options': 'nosniff',
        });
        if (upstream.body) {
          return Readable.fromWeb(upstream.body).pipe(res);
        }
        return res.status(502).json({ error: 'Document content could not be retrieved', code: 'DOCUMENT_CONTENT_UNAVAILABLE' });
      } catch (error) {
        return next(error);
      }
    },

    async review(req, res, next) {
      try {
        validateProviderId(req.params.providerId);
        if (!mongoose.isObjectIdOrHexString(req.params.documentId)) {
          throw new AppError('Invalid document identifier', 400, 'INVALID_ID');
        }
        if (!['accepted', 'rejected'].includes(req.body?.status)) {
          throw new AppError('Document status must be accepted or rejected', 400, 'VALIDATION_ERROR');
        }
        const requiresVerificationRevocation =
          req.body.status === 'rejected' &&
          typeof store.isProviderVerified === 'function' &&
          (await store.isProviderVerified(req.params.providerId));
        const document = requiresVerificationRevocation
          ? await store.runTx(async (session) => {
              const reviewedDocument = await store.reviewDocument(
                req.params.documentId,
                req.params.providerId,
                req.body.status,
                req.user._id,
                session
              );
              if (!reviewedDocument) return null;

              if (
                typeof store.latestAcceptedTypes === 'function' &&
                typeof store.reopenVerifiedProvider === 'function'
              ) {
                const acceptedTypes = await store.latestAcceptedTypes(
                  req.params.providerId,
                  session
                );
                if (!REQUIRED_DOCUMENT_TYPES.every((type) => acceptedTypes.includes(type))) {
                  await store.reopenVerifiedProvider(req.params.providerId, session);
                }
              }
              return reviewedDocument;
            })
          : await store.reviewDocument(
              req.params.documentId,
              req.params.providerId,
              req.body.status,
              req.user._id
            );
        if (!document) {
          throw new AppError('Provider document not found', 404, 'DOCUMENT_NOT_FOUND');
        }
        return res.status(200).json({ document: serializeMetadata(document) });
      } catch (error) {
        return next(error);
      }
    },

    async verifiedSummary(_req, res, next) {
      try {
        const verifiedProviderCount = await store.countVerified();
        return res.status(200).json({ verifiedProviderCount });
      } catch (error) {
        return next(error);
      }
    },
  };
}

export { validateDocumentSignature };
export const providerDocumentController = createProviderDocumentController();

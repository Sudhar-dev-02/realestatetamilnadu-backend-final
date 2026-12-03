const express = require('express');
const {
  getPublicProperties,
  getPublicPropertyById,
  getRecommendedProperties,
  addPropertyReview,
  markPropertyInterested,
  unmarkPropertyInterested,
  submitPropertyEnquiry,
  submitPublicProperty,
  getSellerListingQuota,
  getPublicMediators,
  getPublicMediatorProfile,
  getPublicSellerProfile,
  addProfileReview,
} = require('../controllers/propertyController');

const { uploadPropertyImages, uploadPropertyMedia } = require('../middleware/uploadMiddleware');
const { sendSuccess, sendError } = require('../utils/apiResponse');

const router = express.Router();

// Property images upload (multipart, up to 15 photos)
router.post('/upload-images', (req, res, next) => {
  uploadPropertyImages.array('images', 15)(req, res, (err) => {
    if (err) {
      return sendError(res, err.message || 'Image upload failed', err.statusCode || 400);
    }
    if (!req.files || req.files.length === 0) {
      return sendError(res, 'No image files provided for upload', 400);
    }
    const urls = Array.from(new Set(req.files.map((file) => `/uploads/properties/${file.filename}`)));
    return sendSuccess(res, 'Images uploaded successfully', { urls }, 201);
  });
});

// Single media file upload (for floor plan image/pdf or property video)
router.post('/upload-media', (req, res, next) => {
  uploadPropertyMedia.single('file')(req, res, (err) => {
    if (err) {
      return sendError(res, err.message || 'Media upload failed', err.statusCode || 400);
    }
    if (!req.file) {
      return sendError(res, 'No media file provided for upload', 400);
    }
    const url = `/uploads/properties/${req.file.filename}`;
    return sendSuccess(res, 'Media uploaded successfully', { url }, 201);
  });
});

// Public property routes
router.get('/', getPublicProperties);
router.get('/recommended', getRecommendedProperties);
router.get('/mediators-public', getPublicMediators);
router.get('/seller-listing-quota', getSellerListingQuota);
router.post('/submit-public', submitPublicProperty);
router.get('/mediator-public/:id', getPublicMediatorProfile);
router.post('/mediator-public/:id/reviews', addProfileReview);
router.get('/seller-public/:id', getPublicSellerProfile);
router.post('/seller-public/:id/reviews', addProfileReview);
router.get('/:id', getPublicPropertyById);
router.post('/:id/reviews', addPropertyReview);
router.post('/:id/interest', markPropertyInterested);
router.delete('/:id/interest', unmarkPropertyInterested);
router.post('/:id/enquire', submitPropertyEnquiry);

module.exports = router;


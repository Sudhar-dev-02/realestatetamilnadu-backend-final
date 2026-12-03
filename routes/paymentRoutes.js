const express = require('express');
const router = express.Router();
const { protect } = require('../middleware/authMiddleware');
const {
  createPaymentOrder,
  verifyPayment,
  createSubscriptionOrder,
  verifySubscriptionPayment,
  recordFailedPayment,
  razorpayWebhook,
} = require('../controllers/paymentController');

// Create Razorpay Order for Promotions / Pay-per-listing
router.post('/create-order', protect, createPaymentOrder);

// Verify Razorpay Payment & Auto Approve Promotion
router.post('/verify', protect, verifyPayment);

// Create Razorpay Order for Subscriptions
router.post('/create-subscription-order', protect, createSubscriptionOrder);

// Verify Razorpay Payment & Auto Activate Subscription
router.post('/verify-subscription', protect, verifySubscriptionPayment);

// Record Failed/Cancelled Payment
router.post('/record-failed', protect, recordFailedPayment);

// Razorpay Webhook Callback
router.post('/webhook', razorpayWebhook);

module.exports = router;

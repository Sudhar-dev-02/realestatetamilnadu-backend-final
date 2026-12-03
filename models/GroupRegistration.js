const mongoose = require('mongoose');

const GroupRegistrationSchema = new mongoose.Schema(
  {
    fullName: {
      type: String,
      required: [true, 'Full name is required'],
      trim: true,
    },
    countryCode: {
      type: String,
      default: '+91',
      trim: true,
    },
    whatsapp: {
      type: String,
      required: [true, 'WhatsApp number is required'],
      trim: true,
    },
    city: {
      type: String,
      default: '',
      trim: true,
    },
    role: {
      type: String,
      enum: ['Buyer', 'Seller', 'Mediator'],
      required: [true, 'Role is required'],
    },
    agreedToTerms: {
      type: Boolean,
      default: true,
    },
    amount: {
      type: Number,
      required: true,
      default: 99,
    },
    currency: {
      type: String,
      default: 'INR',
    },
    paymentStatus: {
      type: String,
      enum: ['pending', 'success', 'failed'],
      default: 'pending',
    },
    razorpayOrderId: {
      type: String,
      default: '',
    },
    razorpayPaymentId: {
      type: String,
      default: '',
    },
    razorpaySignature: {
      type: String,
      default: '',
    },
    failureReason: {
      type: String,
      default: '',
    },
    paidAt: {
      type: Date,
      default: null,
    },
    failedAt: {
      type: Date,
      default: null,
    },
  },
  {
    timestamps: true,
  }
);

GroupRegistrationSchema.index({ paymentStatus: 1, createdAt: -1 });
GroupRegistrationSchema.index({ razorpayOrderId: 1 });

module.exports = mongoose.model('GroupRegistration', GroupRegistrationSchema);


const mongoose = require('mongoose');

const NOTIFICATION_TYPES = [
  'PROPERTY_INTEREST',
  'PROPERTY_VISIT',
  'PROPERTY_ENQUIRY',
  'UNLOCK_BUYERS_CTA',
  'SYSTEM',
];

const NotificationSchema = new mongoose.Schema(
  {
    recipient: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
      required: true,
      index: true,
    },
    property: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Property',
      default: null,
      index: true,
    },
    type: {
      type: String,
      enum: NOTIFICATION_TYPES,
      required: true,
      index: true,
    },
    title: {
      type: String,
      required: true,
      trim: true,
    },
    message: {
      type: String,
      required: true,
      trim: true,
    },
    count: {
      type: Number,
      default: 1,
    },
    actionLabel: {
      type: String,
      default: '',
      trim: true,
    },
    actionTab: {
      type: String,
      default: 'enquiries',
      trim: true,
    },
    isLockedCta: {
      type: Boolean,
      default: false,
    },
    unlockAmount: {
      type: Number,
      default: 0,
    },
    propertyTitle: {
      type: String,
      default: '',
      trim: true,
    },
    propertyImage: {
      type: String,
      default: '',
    },
    isRead: {
      type: Boolean,
      default: false,
      index: true,
    },
    lastActivityAt: {
      type: Date,
      default: Date.now,
      index: true,
    },
  },
  {
    timestamps: true,
  }
);

NotificationSchema.index({ recipient: 1, lastActivityAt: -1 });
NotificationSchema.index({ recipient: 1, property: 1, type: 1 });

module.exports = {
  Notification: mongoose.model('Notification', NotificationSchema),
  NOTIFICATION_TYPES,
};


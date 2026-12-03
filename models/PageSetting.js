const mongoose = require('mongoose');

const PageSettingSchema = new mongoose.Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      default: 'payment_terms',
    },
    title: {
      type: String,
      default: 'Payment Terms & Conditions',
    },
    subtitle: {
      type: String,
      default: 'Please review and accept our payment terms before completing your transaction.',
    },
    content: {
      type: String,
      default: `1. All payments made for property listing fees, top listings, promotions, and mediator subscription plans are non-refundable once the service or listing has been activated.
2. Property details, photos, and contact information submitted must be accurate, authentic, and comply with all Real Estate Tamil Nadu regulatory standards.
3. Subscription plans and featured listing durations are activated immediately upon successful payment verification.
4. If a transaction is interrupted or debited without confirmation, the payment gateway will auto-reconcile within 24-48 business hours.
5. Real Estate Tamil Nadu reserves the right to suspend or remove any fraudulent, misleading, or unauthorized property listing without a refund.
6. By proceeding with this payment, you authorize Real Estate Tamil Nadu and its authorized payment partner (Razorpay) to securely process your transaction.`,
    },
    lastUpdated: {
      type: Date,
      default: Date.now,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('PageSetting', PageSettingSchema);

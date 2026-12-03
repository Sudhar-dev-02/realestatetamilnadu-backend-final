const mongoose = require('mongoose');

const SubscriptionPlanSchema = new mongoose.Schema(
  {
    name: {
      type: String,
      required: [true, 'Plan name is required'],
      trim: true,
      unique: true,
    },
    desc: {
      type: String,
      default: 'Join us every month for a very reasonable price',
      trim: true,
    },
    monthlyPrice: {
      type: Number,
      required: [true, 'Monthly price is required'],
      min: 0,
    },
    annualPrice: {
      type: Number,
      required: [true, 'Annual price is required'],
      min: 0,
    },
    popular: {
      type: Boolean,
      default: false,
    },
    features: [
      {
        text: { type: String, required: true },
        included: { type: Boolean, default: true },
      },
    ],
    order: {
      type: Number,
      default: 0,
    },
    isActive: {
      type: Boolean,
      default: true,
    },
  },
  {
    timestamps: true,
  }
);

const SubscriptionPlan = mongoose.model('SubscriptionPlan', SubscriptionPlanSchema);

const DEFAULT_PLANS = [
  {
    name: 'Starter',
    desc: 'Best for new mediators and local area coverage',
    monthlyPrice: 499,
    annualPrice: 4999,
    popular: false,
    order: 1,
    isActive: true,
    features: [
      { text: '1 District Coverage', included: true },
      { text: '10 Active Listings', included: false },
      { text: 'Unlimited Enquiries*', included: false },
      { text: 'Public Profile + RTN-ID + QR', included: false },
      { text: 'Basic CRM & Site Visit Tracker', included: false },
      { text: 'Standard Support', included: false },
    ],
  },
  {
    name: 'Growth',
    desc: 'For expanding mediators with more listings and reach',
    monthlyPrice: 999,
    annualPrice: 9999,
    popular: true,
    order: 2,
    isActive: true,
    features: [
      { text: '3 Districts Coverage', included: true },
      { text: '50 Active Listings', included: true },
      { text: 'Advanced CRM + Lead Pipeline', included: true },
      { text: 'Deal Tracking + Follow-up Alerts', included: true },
      { text: '2 Top Listing Credits/Month', included: true },
      { text: 'Priority Support + Monthly Report', included: true },
    ],
  },
  {
    name: 'Pro',
    desc: 'For established mediators with maximum exposure',
    monthlyPrice: 1999,
    annualPrice: 19999,
    popular: false,
    order: 3,
    isActive: true,
    features: [
      { text: 'Tamil Nadu-Wide Coverage', included: true },
      { text: '150 Active Listings', included: true },
      { text: 'Full Analytics + District Reports', included: true },
      { text: '5 Top Listing Credits/Month', included: true },
      { text: 'Sales Boost + 2 Team Users', included: false },
      { text: 'Priority Support + Export Reports', included: false },
    ],
  },
];

let seedingPromise = null;
const ensureDefaultPlans = async () => {
  const count = await SubscriptionPlan.countDocuments();
  if (count > 0) return;
  if (!seedingPromise) {
    seedingPromise = SubscriptionPlan.insertMany(DEFAULT_PLANS, { ordered: false })
      .catch((err) => {
        if (err?.code !== 11000) console.warn('[SubscriptionPlan] Default seed warning:', err.message);
      })
      .finally(() => {
        seedingPromise = null;
      });
  }
  await seedingPromise;
};

module.exports = SubscriptionPlan;
module.exports.ensureDefaultPlans = ensureDefaultPlans;

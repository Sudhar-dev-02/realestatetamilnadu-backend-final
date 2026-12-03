const GroupRegistration = require('../models/GroupRegistration');
const PromotionSetting = require('../models/PromotionSetting');
const {
  createRazorpayOrderDirect,
  verifyRazorpayPaymentDirect,
} = require('./paymentController');
const { sendSuccess, sendError } = require('../utils/apiResponse');

/**
 * Helper to fetch current configured group registration fees per role
 */
const getConfiguredGroupFees = async () => {
  let settings = await PromotionSetting.findOne();
  if (!settings) {
    settings = await PromotionSetting.create({});
  }
  const fallback = Number(settings.groupRegistrationFee) > 0 ? Number(settings.groupRegistrationFee) : 99;
  const raw = settings.groupRegistrationFees || {};
  return {
    Buyer: Number(raw.Buyer) > 0 ? Number(raw.Buyer) : fallback,
    Seller: Number(raw.Seller) > 0 ? Number(raw.Seller) : fallback,
    Mediator: Number(raw.Mediator) > 0 ? Number(raw.Mediator) : fallback,
  };
};

/**
 * @desc    Get Public Group Registration Settings (Fee amounts per role)
 * @route   GET /api/group/settings
 * @access  Public
 */
const getGroupSettings = async (req, res, next) => {
  try {
    const fees = await getConfiguredGroupFees();
    return sendSuccess(res, 'Group registration settings retrieved', {
      fees,
      fee: fees.Buyer,
      currency: 'INR',
    });
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Create Group Registration & Razorpay Order (logs pending attempt immediately)
 * @route   POST /api/group/create-order
 * @access  Public
 */
const createGroupOrder = async (req, res, next) => {
  try {
    const { fullName, countryCode = '+91', whatsapp, city = '', role, agreedToTerms } = req.body;

    const cleanName = String(fullName || '').trim();
    const cleanPhone = String(whatsapp || '').replace(/\D/g, '').slice(0, 15);
    const cleanCity = String(city || '').trim();
    const cleanRole = String(role || '').trim();

    if (!cleanName) {
      return sendError(res, 'Full name is required.', 400);
    }
    if (cleanPhone.length < 10) {
      return sendError(res, 'Please enter a valid 10-digit WhatsApp number.', 400);
    }
    if (!['Buyer', 'Seller', 'Mediator'].includes(cleanRole)) {
      return sendError(res, 'Please select a valid role (Buyer, Seller, or Mediator).', 400);
    }
    if (!agreedToTerms) {
      return sendError(res, 'Please agree to the Terms & Conditions and Refund Policy.', 400);
    }

    const fees = await getConfiguredGroupFees();
    const amount = fees[cleanRole] || fees.Buyer;

    // Create registration record immediately as pending so admin sees all attempts
    const registration = await GroupRegistration.create({
      fullName: cleanName,
      countryCode: String(countryCode || '+91').trim(),
      whatsapp: cleanPhone,
      city: cleanCity,
      role: cleanRole,
      agreedToTerms: true,
      amount,
      currency: 'INR',
      paymentStatus: 'pending',
    });

    const receipt = `grp_${registration._id.toString().slice(-10)}_${Date.now().toString().slice(-6)}`;

    try {
      const orderData = await createRazorpayOrderDirect({
        amount,
        receipt,
        notes: {
          category: 'GROUP_REGISTRATION',
          groupRegistrationId: registration._id.toString(),
          fullName: cleanName,
          whatsapp: `${countryCode}${cleanPhone}`,
          city: cleanCity,
          role: cleanRole,
        },
      });

      registration.razorpayOrderId = orderData.orderId || '';
      await registration.save();

      return sendSuccess(res, 'Group registration order created', {
        registrationId: registration._id,
        orderData,
      });
    } catch (rzpErr) {
      registration.paymentStatus = 'failed';
      registration.failureReason = rzpErr.message || 'Failed to initialize Razorpay order';
      registration.failedAt = new Date();
      await registration.save();
      return sendError(res, registration.failureReason, 500);
    }
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Verify Razorpay Payment for Group Registration
 * @route   POST /api/group/verify-payment
 * @access  Public
 */
const verifyGroupPayment = async (req, res, next) => {
  try {
    const {
      registrationId,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
    } = req.body;

    if (!registrationId) {
      return sendError(res, 'Registration ID is required.', 400);
    }

    const registration = await GroupRegistration.findById(registrationId);
    if (!registration) {
      return sendError(res, 'Registration record not found.', 404);
    }

    const verification = await verifyRazorpayPaymentDirect({
      orderId: razorpay_order_id || registration.razorpayOrderId,
      paymentId: razorpay_payment_id,
      signature: razorpay_signature,
    });

    if (!verification.success) {
      registration.paymentStatus = 'failed';
      registration.razorpayPaymentId = razorpay_payment_id || registration.razorpayPaymentId;
      registration.failureReason = verification.error || 'Payment verification failed';
      registration.failedAt = new Date();
      await registration.save();

      return sendError(res, registration.failureReason, 400);
    }

    registration.paymentStatus = 'success';
    registration.razorpayOrderId = razorpay_order_id || registration.razorpayOrderId;
    registration.razorpayPaymentId = verification.txnId || razorpay_payment_id || '';
    registration.razorpaySignature = razorpay_signature || '';
    registration.failureReason = '';
    registration.paidAt = new Date();
    await registration.save();

    return sendSuccess(res, 'Registration and payment verified successfully!', {
      registration,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Record Failed or Cancelled Group Payment Attempt
 * @route   POST /api/group/record-failed
 * @access  Public
 */
const recordGroupFailedPayment = async (req, res, next) => {
  try {
    const {
      registrationId,
      razorpayOrderId,
      razorpayPaymentId,
      failureReason,
    } = req.body;

    let registration = null;
    if (registrationId) {
      registration = await GroupRegistration.findById(registrationId);
    } else if (razorpayOrderId) {
      registration = await GroupRegistration.findOne({ razorpayOrderId });
    }

    if (!registration) {
      return sendError(res, 'Registration record not found.', 404);
    }

    // Do not overwrite an already successful payment
    if (registration.paymentStatus === 'success') {
      return sendSuccess(res, 'Payment already marked as success.', { registration });
    }

    registration.paymentStatus = 'failed';
    if (razorpayOrderId) registration.razorpayOrderId = razorpayOrderId;
    if (razorpayPaymentId) registration.razorpayPaymentId = razorpayPaymentId;
    registration.failureReason = String(failureReason || 'Payment failed or cancelled by user').slice(0, 500);
    registration.failedAt = new Date();
    await registration.save();

    return sendSuccess(res, 'Failed payment attempt recorded.', { registration });
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Admin: Get Group Settings & All Group Registrations
 * @route   GET /api/admin/group-payments
 * @access  Private (SUPER_ADMIN)
 */
const getAdminGroupPayments = async (req, res, next) => {
  try {
    const fees = await getConfiguredGroupFees();
    const registrations = await GroupRegistration.find().sort({ createdAt: -1 }).lean();

    const stats = {
      total: registrations.length,
      successCount: registrations.filter((r) => r.paymentStatus === 'success').length,
      failedCount: registrations.filter((r) => r.paymentStatus === 'failed').length,
      pendingCount: registrations.filter((r) => r.paymentStatus === 'pending').length,
      totalRevenue: registrations
        .filter((r) => r.paymentStatus === 'success')
        .reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
    };

    return sendSuccess(res, 'Group registrations and settings retrieved', {
      fees,
      fee: fees.Buyer,
      stats,
      registrations,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Admin: Update Group Registration Payment Fees per Role
 * @route   PUT /api/admin/group-settings
 * @access  Private (SUPER_ADMIN)
 */
const updateAdminGroupSettings = async (req, res, next) => {
  try {
    const payload = req.body?.fees || req.body || {};
    const buyerFee = Number(payload.Buyer ?? req.body?.fee);
    const sellerFee = Number(payload.Seller ?? req.body?.fee);
    const mediatorFee = Number(payload.Mediator ?? req.body?.fee);

    if (
      !Number.isFinite(buyerFee) || buyerFee < 1 ||
      !Number.isFinite(sellerFee) || sellerFee < 1 ||
      !Number.isFinite(mediatorFee) || mediatorFee < 1
    ) {
      return sendError(res, 'Please enter valid payment amounts (minimum ₹1) for Buyer, Seller, and Mediator.', 400);
    }

    let settings = await PromotionSetting.findOne();
    if (!settings) {
      settings = new PromotionSetting({});
    }
    settings.groupRegistrationFee = Math.round(buyerFee);
    settings.groupRegistrationFees = {
      Buyer: Math.round(buyerFee),
      Seller: Math.round(sellerFee),
      Mediator: Math.round(mediatorFee),
    };
    await settings.save();

    return sendSuccess(res, 'Group payment amounts updated successfully.', {
      fees: settings.groupRegistrationFees,
      fee: settings.groupRegistrationFee,
    });
  } catch (err) {
    next(err);
  }
};

/**
 * @desc    Admin: Delete a Group Registration Entry
 * @route   DELETE /api/admin/group-payments/:id
 * @access  Private (SUPER_ADMIN)
 */
const deleteAdminGroupPayment = async (req, res, next) => {
  try {
    const deleted = await GroupRegistration.findByIdAndDelete(req.params.id);
    if (!deleted) {
      return sendError(res, 'Registration entry not found.', 404);
    }
    return sendSuccess(res, 'Registration entry deleted successfully.');
  } catch (err) {
    next(err);
  }
};

module.exports = {
  getGroupSettings,
  createGroupOrder,
  verifyGroupPayment,
  recordGroupFailedPayment,
  getAdminGroupPayments,
  updateAdminGroupSettings,
  deleteAdminGroupPayment,
};


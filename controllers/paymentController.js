const crypto = require('crypto');
const Razorpay = require('razorpay');
const { Property } = require('../models/Property');
const PromotionRequest = require('../models/PromotionRequest');
const { sendSuccess, sendError } = require('../utils/apiResponse');

// Razorpay Credentials & Configuration
const RAZORPAY_KEY_ID = (process.env.RAZORPAY_KEY_ID || '').trim();
const RAZORPAY_KEY_SECRET = (process.env.RAZORPAY_KEY_SECRET || '').trim();

/**
 * Validate configuration at startup
 */
const isRazorpayConfigured = () => {
  return Boolean(
    RAZORPAY_KEY_ID &&
    RAZORPAY_KEY_SECRET &&
    !RAZORPAY_KEY_ID.includes('placeholder') &&
    !RAZORPAY_KEY_SECRET.includes('placeholder')
  );
};

if (!isRazorpayConfigured()) {
  console.warn(
    '[Razorpay] RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are missing or set to placeholder in backend/.env. Online payments will require valid keys.'
  );
} else {
  console.log(`[Razorpay] Configured with Key ID: ${RAZORPAY_KEY_ID.slice(0, 8)}... (${RAZORPAY_KEY_ID.startsWith('rzp_live') ? 'LIVE' : 'TEST'} mode)`);
}

/**
 * Singleton / Instance getter for Razorpay
 */
const getRazorpayInstance = () => {
  if (!isRazorpayConfigured()) {
    throw new Error(
      'Razorpay payment gateway is not configured on the server. Please set valid RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET in backend/.env.'
    );
  }
  return new Razorpay({
    key_id: RAZORPAY_KEY_ID,
    key_secret: RAZORPAY_KEY_SECRET,
  });
};

/**
 * Verify Razorpay HMAC SHA256 Signature
 */
const verifyRazorpaySignature = (orderId, paymentId, signature) => {
  if (!orderId || !paymentId || !signature || !RAZORPAY_KEY_SECRET) {
    return false;
  }
  try {
    const expectedSignature = crypto
      .createHmac('sha256', RAZORPAY_KEY_SECRET)
      .update(`${orderId}|${paymentId}`)
      .digest('hex');
    return expectedSignature === signature;
  } catch (err) {
    console.error('[Razorpay] Signature verification error:', err.message);
    return false;
  }
};

/**
 * Direct Helper to create an order (usable by propertyController & others)
 */
const createRazorpayOrderDirect = async ({ amount, receipt, notes = {} }) => {
  const rzp = getRazorpayInstance();
  const amountInPaise = Math.round(Number(amount) * 100);

  const order = await rzp.orders.create({
    amount: amountInPaise,
    currency: 'INR',
    receipt: receipt || `rcpt_${Date.now()}`,
    payment_capture: 1, // Auto-capture payments upon authorization
    notes,
  });

  return {
    orderId: order.id,
    keyId: RAZORPAY_KEY_ID,
    amount: order.amount,
    orderAmount: Number(amount),
    orderCurrency: order.currency || 'INR',
    gateway: 'razorpay',
    paymentSessionId: order.id,
    environment: RAZORPAY_KEY_ID.startsWith('rzp_live') ? 'PRODUCTION' : 'SANDBOX',
  };
};

/**
 * Direct Helper to verify payment status (usable by propertyController & others)
 */
const verifyRazorpayPaymentDirect = async ({ orderId, paymentId, signature }) => {
  const rzp = getRazorpayInstance();

  // 1. Signature check (Cryptographic verification via HMAC SHA-256)
  if (orderId && paymentId && signature) {
    const signatureValid = verifyRazorpaySignature(orderId, paymentId, signature);
    if (signatureValid) {
      // Confirm payment is captured or auto-capture if in authorized state
      try {
        const payment = await rzp.payments.fetch(paymentId);
        if (payment && payment.status === 'authorized') {
          await rzp.payments.capture(paymentId, payment.amount, 'INR');
        }
        return { success: true, txnId: paymentId, payment };
      } catch (capErr) {
        // If fetch fails but signature was valid, signature takes priority
        console.warn('[Razorpay] Signature valid, payment fetch/capture warning:', capErr.message);
        return { success: true, txnId: paymentId };
      }
    }
  }

  // 2. Fetch payment from Razorpay API directly
  if (paymentId) {
    try {
      const payment = await rzp.payments.fetch(paymentId);
      if (payment) {
        // If orderId was specified, ensure it belongs to the same order
        if (orderId && payment.order_id && payment.order_id !== orderId) {
          return {
            success: false,
            error: `Payment order mismatch. Expected ${orderId}, got ${payment.order_id}`,
          };
        }

        if (payment.status === 'captured') {
          return { success: true, txnId: paymentId, payment };
        } else if (payment.status === 'authorized') {
          await rzp.payments.capture(paymentId, payment.amount, 'INR');
          return { success: true, txnId: paymentId, payment };
        } else if (payment.status === 'failed') {
          return {
            success: false,
            error:
              payment.error_description ||
              payment.error_reason ||
              'Payment failed or declined by card issuer/bank.',
          };
        }
      }
    } catch (err) {
      console.warn('[Razorpay] Direct fetch error:', err.message);
    }
  }

  // 3. Fallback: check order status on Razorpay API
  if (orderId) {
    try {
      const order = await rzp.orders.fetch(orderId);
      if (order && order.status === 'paid') {
        return { success: true, txnId: orderId, order };
      }
    } catch (err) {
      console.warn('[Razorpay] Direct order fetch error:', err.message);
    }
  }

  return { success: false, error: 'Payment signature or status could not be verified on Razorpay.' };
};

/**
 * @desc    Create Razorpay Payment Order for Promotions
 * @route   POST /api/payment/create-order
 * @access  Private
 */
const createPaymentOrder = async (req, res, next) => {
  try {
    const { amount = 299, category = 'TOP_LISTING' } = req.body;
    const user = req.user;

    const receipt = `promo_${category.toLowerCase().slice(0, 10)}_${Date.now()}`;
    const orderData = await createRazorpayOrderDirect({
      amount: Number(amount) || 299,
      receipt,
      notes: {
        category,
        userId: user._id.toString(),
        userName: user.name || '',
        userEmail: user.email || '',
        userPhone: user.phone || '',
      },
    });

    return sendSuccess(res, 'Razorpay payment order created successfully', orderData);
  } catch (error) {
    console.error('Error creating Razorpay order:', error.message);
    return sendError(res, error.message || 'Failed to initialize online payment', 500);
  }
};

/**
 * @desc    Verify Razorpay Payment & Auto-Approve Promotion
 * @route   POST /api/payment/verify
 * @access  Private
 */
const verifyPayment = async (req, res, next) => {
  try {
    const {
      orderId: rawOrderId,
      paymentId: rawPaymentId,
      signature: rawSignature,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      propertyId,
      topListingScope = 'district_wise',
      selectedDistrict = '',
      durationPlan = '1_week',
      amountPaid = 299,
      promotionCategory = 'TOP_LISTING',
      socialMediaPlanId = '',
      socialMediaPlanName = '',
      socialMediaServices = [],
    } = req.body;

    const orderId = razorpay_order_id || rawOrderId;
    const paymentId = razorpay_payment_id || rawPaymentId;
    const signature = razorpay_signature || rawSignature;

    if (!orderId && !paymentId) {
      return sendError(res, 'Razorpay Order ID or Payment ID is required for verification', 400);
    }

    const verification = await verifyRazorpayPaymentDirect({ orderId, paymentId, signature });

    const isSocialMedia =
      promotionCategory === 'SOCIAL_MEDIA' ||
      (orderId && String(orderId).toLowerCase().includes('social')) ||
      Boolean(socialMediaPlanId || socialMediaPlanName);

    const actualCategory = isSocialMedia ? 'SOCIAL_MEDIA' : 'TOP_LISTING';
    const actualType = isSocialMedia ? 'SOCIAL_MEDIA' : 'TOP_LIST_LANDING';

    let durationDays = 7;
    if (durationPlan === '1_month' || durationPlan === 'month') {
      durationDays = 30;
    }

    if (!verification.success) {
      // Record failed payment attempt
      const failTxnId = paymentId || orderId || `FAIL_${Date.now()}`;
      const existingFailed = await PromotionRequest.findOne({ transactionId: failTxnId });
      if (!existingFailed) {
        try {
          await PromotionRequest.create({
            mediator: req.user._id,
            promotionCategory: actualCategory,
            promotionType: actualType,
            topListingScope: actualCategory === 'TOP_LISTING' ? (topListingScope === 'overall' ? 'overall' : 'district_wise') : undefined,
            selectedDistrict: actualCategory === 'TOP_LISTING' ? (topListingScope === 'overall' ? '' : selectedDistrict) : undefined,
            durationPlan: durationPlan === '1_month' ? '1_month' : '1_week',
            durationDays: actualCategory === 'SOCIAL_MEDIA' ? 0 : durationDays,
            socialMediaPlanId: isSocialMedia ? socialMediaPlanId : undefined,
            socialMediaPlanName: isSocialMedia ? socialMediaPlanName : undefined,
            socialMediaServices: isSocialMedia ? socialMediaServices : [],
            property: propertyId || null,
            amountPaid: Number(amountPaid) || 0,
            paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT_FAILED',
            transactionId: failTxnId,
            status: 'failed',
            startDate: null,
            endDate: null,
            adminNotes: 'Payment verification failed on Razorpay. Property was NOT promoted.',
          });
        } catch (err) {
          console.warn('Could not record failed promotion payment:', err.message);
        }
      }

      return sendError(res, verification.error || 'Payment verification failed. Please check payment status.', 400);
    }

    const txnId = verification.txnId || paymentId || orderId;

    // Check if duplicate verification
    const existingRequest = await PromotionRequest.findOne({ transactionId: txnId });
    if (existingRequest) {
      return sendSuccess(res, 'Payment already verified and promotion activated!', existingRequest);
    }

    let targetProperty = null;
    if (propertyId) {
      targetProperty = await Property.findById(propertyId);
      if (!targetProperty) {
        return sendError(res, 'Property specified for promotion not found', 404);
      }

      const isOwner = targetProperty.seller && targetProperty.seller.toString() === req.user._id.toString();
      const isAssignedMediator = targetProperty.mediator && targetProperty.mediator.toString() === req.user._id.toString();
      const isSuperAdmin = req.user.role === 'SUPER_ADMIN';

      if (!isOwner && !isAssignedMediator && !isSuperAdmin) {
        return sendError(res, 'Access denied: You are not authorized to promote this property', 403);
      }
    }

    const startDate = new Date();
    const endDate = new Date(startDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

    const promotionRequest = new PromotionRequest({
      mediator: req.user._id,
      promotionCategory: actualCategory,
      promotionType: actualType,
      topListingScope: actualCategory === 'TOP_LISTING' ? (topListingScope === 'overall' ? 'overall' : 'district_wise') : undefined,
      selectedDistrict: actualCategory === 'TOP_LISTING' ? (topListingScope === 'overall' ? '' : (selectedDistrict || (targetProperty ? targetProperty.city : '') || '')) : undefined,
      durationPlan: durationPlan === '1_month' ? '1_month' : '1_week',
      durationDays: actualCategory === 'SOCIAL_MEDIA' ? 0 : durationDays,
      socialMediaPlanId: isSocialMedia ? socialMediaPlanId : undefined,
      socialMediaPlanName: isSocialMedia ? socialMediaPlanName : undefined,
      socialMediaServices: isSocialMedia ? socialMediaServices : [],
      property: propertyId || null,
      amountPaid: Number(amountPaid) || 299,
      paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT',
      transactionId: txnId,
      status: 'approved',
      startDate,
      endDate,
      adminNotes: `Auto-approved via Razorpay Online Gateway (${actualCategory}) on ${startDate.toLocaleString('en-IN')}`,
    });

    await promotionRequest.save();

    if (actualCategory === 'TOP_LISTING' && targetProperty) {
      targetProperty.featured = true;
      targetProperty.topListing = {
        isActive: true,
        scope: topListingScope === 'overall' ? 'overall' : 'district_wise',
        district: topListingScope === 'overall' ? '' : (selectedDistrict || targetProperty.city || ''),
        startDate,
        endDate,
      };
      await targetProperty.save();
    }

    const populatedRequest = await PromotionRequest.findById(promotionRequest._id)
      .populate('mediator', 'name email phone role')
      .populate('property');

    const successMessage = isSocialMedia
      ? 'Online payment verified successfully! Social Media Campaign application submitted & active.'
      : 'Online payment verified successfully! Property is now TOP LISTED.';

    return sendSuccess(res, successMessage, populatedRequest, 201);
  } catch (error) {
    console.error('Error verifying Razorpay payment:', error.message);
    return sendError(res, error.message || 'Failed to verify payment', 500);
  }
};

/**
 * @desc    Create Razorpay Payment Order for Subscription Plans
 * @route   POST /api/payment/create-subscription-order
 * @access  Private
 */
const createSubscriptionOrder = async (req, res, next) => {
  try {
    const { amount = 99, planId = 'seller_premium_monthly', billingCycle = 'monthly' } = req.body;
    const user = req.user;

    const receipt = `sub_${(user.role || 'user').toLowerCase().slice(0, 6)}_${Date.now()}`;
    const orderData = await createRazorpayOrderDirect({
      amount: Number(amount) || 99,
      receipt,
      notes: {
        category: 'SUBSCRIPTION',
        planId: String(planId),
        billingCycle: String(billingCycle),
        userId: user._id.toString(),
        userName: user.name || '',
        userEmail: user.email || '',
        userRole: user.role || 'USER',
      },
    });

    return sendSuccess(res, 'Razorpay subscription order created successfully', orderData);
  } catch (error) {
    console.error('Error creating Razorpay subscription order:', error.message);
    return sendError(res, error.message || 'Failed to initialize subscription payment', 500);
  }
};

/**
 * @desc    Verify Razorpay Payment & Auto-Activate Subscription
 * @route   POST /api/payment/verify-subscription
 * @access  Private
 */
const verifySubscriptionPayment = async (req, res, next) => {
  try {
    const {
      orderId: rawOrderId,
      paymentId: rawPaymentId,
      signature: rawSignature,
      razorpay_order_id,
      razorpay_payment_id,
      razorpay_signature,
      planId = 'seller_premium_monthly',
      planName,
      billingCycle = 'monthly',
      durationMonths = 1,
      amountPaid = 99,
    } = req.body;

    const orderId = razorpay_order_id || rawOrderId;
    const paymentId = razorpay_payment_id || rawPaymentId;
    const signature = razorpay_signature || rawSignature;

    if (!orderId && !paymentId) {
      return sendError(res, 'Razorpay Order ID or Payment ID is required for subscription verification', 400);
    }

    const { User } = require('../models/User');
    const user = await User.findById(req.user._id);
    if (!user) {
      return sendError(res, 'User not found', 404);
    }

    const SubscriptionTransaction = require('../models/SubscriptionTransaction');
    const isAnnual = billingCycle === 'annual' || billingCycle === 'yearly' || Number(durationMonths) === 12;

    let finalPlanName = planName;
    if (!finalPlanName && planId) {
      try {
        const SubscriptionPlan = require('../models/SubscriptionPlan');
        const dbPlan = await SubscriptionPlan.findById(planId);
        if (dbPlan) finalPlanName = isAnnual ? `${dbPlan.name} (1 Year)` : dbPlan.name;
      } catch (e) {}
    }
    if (!finalPlanName) {
      if (planId === 'starter' || (typeof planId === 'string' && planId.toLowerCase().includes('starter'))) {
        finalPlanName = isAnnual ? 'Starter Plan (1 Year)' : 'Starter Plan';
      } else if (planId === 'growth' || (typeof planId === 'string' && planId.toLowerCase().includes('growth'))) {
        finalPlanName = isAnnual ? 'Growth Plan (1 Year)' : 'Growth Plan';
      } else if (planId === 'pro' || (typeof planId === 'string' && planId.toLowerCase().includes('pro'))) {
        finalPlanName = isAnnual ? 'Pro Plan (1 Year)' : 'Pro Plan';
      } else if (user.role === 'SELLER') {
        finalPlanName = isAnnual ? 'Seller Direct Lead Pass (1 Year)' : 'Seller Direct Lead Pass (1 Month)';
      } else {
        finalPlanName = isAnnual ? 'Growth Plan (1 Year)' : 'Growth Plan';
      }
    }

    const verification = await verifyRazorpayPaymentDirect({ orderId, paymentId, signature });

    if (!verification.success) {
      const failTxnId = paymentId || orderId || `FAIL_SUB_${Date.now()}`;
      try {
        await SubscriptionTransaction.create({
          user: user._id,
          userName: user.name || 'Member',
          userRole: user.role || 'USER',
          userEmail: user.email || '',
          planName: finalPlanName,
          billingCycle: billingCycle || 'monthly',
          amountPaid: Number(amountPaid) || 0,
          currency: 'INR',
          transactionStatus: 'failed',
          paymentMethod: 'Razorpay Online Gateway',
          transactionId: failTxnId,
          purchaseDate: new Date(),
          notes: 'Subscription payment verification failed on Razorpay',
        });
      } catch (err) {
        console.warn('Non-critical failed subscription log error:', err.message);
      }
      return sendError(res, verification.error || 'Payment verification failed. Please try again.', 400);
    }

    const txnId = verification.txnId || paymentId || orderId;

    // Idempotency: If this subscription transaction was already recorded as success, return immediately
    const existingTxn = await SubscriptionTransaction.findOne({
      transactionId: txnId,
      transactionStatus: 'success',
    });
    if (existingTxn) {
      return sendSuccess(res, 'Subscription payment already verified and active!', {
        subscription: user.subscription,
        user: { _id: user._id, role: user.role, subscription: user.subscription },
      });
    }

    const durationDays = isAnnual ? 365 : 30;
    const finalAmount = Number(amountPaid) || (isAnnual ? 49990 : 4999);
    const now = new Date();

    const isCurrentActive =
      user.subscription?.status === 'active' &&
      user.subscription?.endDate &&
      new Date(user.subscription.endDate) > now;

    let successMessage = '';

    if (isCurrentActive) {
      const currentEndDate = new Date(user.subscription.endDate);
      const isSamePlan = user.subscription?.planId === planId;
      const newEndDate = new Date(currentEndDate.getTime() + durationDays * 24 * 60 * 60 * 1000);

      user.subscription = {
        planId: planId || user.subscription?.planId || 'enterprise_partner',
        planName: finalPlanName,
        billingCycle: isAnnual ? 'annual' : 'monthly',
        status: 'active',
        startDate: user.subscription.startDate || now,
        endDate: newEndDate,
        amountPaid: (user.subscription.amountPaid || 0) + finalAmount,
        transactionId: txnId,
        paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT',
        submittedAt: now,
        notes: `${isSamePlan ? 'Renewed' : 'Upgraded to ' + finalPlanName} & Extended seamlessly via Razorpay on ${now.toLocaleString('en-IN')}`,
      };
      user.queuedSubscription = undefined;

      successMessage = `🎉 Subscription ${isSamePlan ? 'extended' : 'upgraded to ' + finalPlanName} successfully! Your plan is active until ${newEndDate.toLocaleDateString('en-IN')}.`;
    } else {
      const startDate = now;
      const endDate = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);

      user.subscription = {
        planId: planId || (user.role === 'SELLER' ? (isAnnual ? 'seller_premium_annual' : 'seller_premium_monthly') : 'enterprise_partner'),
        planName: finalPlanName,
        billingCycle: isAnnual ? 'annual' : 'monthly',
        status: 'active',
        startDate,
        endDate,
        amountPaid: finalAmount,
        transactionId: txnId,
        paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT',
        submittedAt: now,
        notes: `Auto-approved via Razorpay Online Gateway on ${now.toLocaleString('en-IN')}`,
      };

      if (user.role === 'SELLER') {
        user.sellerPlan = 'premium';
      }

      successMessage = `🎉 Subscription activated successfully! Your ${finalPlanName} is now ACTIVE.`;
    }

    if (!user.subscriptionHistory) user.subscriptionHistory = [];
    user.subscriptionHistory.push({
      planId: planId || 'pro_mediator',
      planName: finalPlanName,
      billingCycle: isAnnual ? 'annual' : 'monthly',
      amountPaid: finalAmount,
      startDate: isCurrentActive ? new Date(user.subscription.endDate) : now,
      endDate: isCurrentActive
        ? new Date(new Date(user.subscription.endDate).getTime() + durationDays * 24 * 60 * 60 * 1000)
        : new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000),
      transactionId: txnId,
      paymentStatus: 'completed',
    });

    await user.save();

    try {
      await SubscriptionTransaction.create({
        user: user._id,
        userName: user.name,
        userRole: user.role,
        userEmail: user.email,
        planName: finalPlanName,
        billingCycle: isAnnual ? 'annual' : 'monthly',
        amountPaid: finalAmount,
        currency: 'INR',
        transactionStatus: 'success',
        paymentMethod: 'Razorpay Online Gateway',
        transactionId: txnId,
        purchaseDate: now,
        notes: isCurrentActive && user.subscription?.planId !== planId
          ? `Queued plan: Auto-activates on ${new Date(user.subscription.endDate).toLocaleDateString('en-IN')}`
          : 'Instant Auto-Activation via Razorpay',
      });
    } catch (txnErr) {
      console.warn('Non-critical audit log creation error:', txnErr.message);
    }

    return sendSuccess(res, successMessage, user, 200);
  } catch (error) {
    console.error('Error verifying Razorpay subscription payment:', error.message);
    return sendError(res, error.message || 'Failed to verify subscription payment', 500);
  }
};

/**
 * @desc    Record Failed / Cancelled Payment Attempt
 * @route   POST /api/payment/record-failed
 * @access  Private
 */
const recordFailedPayment = async (req, res, next) => {
  try {
    const {
      orderId,
      category = 'TOP_LISTING',
      propertyId,
      topListingScope = 'district_wise',
      selectedDistrict = '',
      durationPlan = '1_week',
      socialMediaPlanId = '',
      socialMediaPlanName = '',
      socialMediaServices = [],
      amountPaid = 0,
      reason = 'Payment was cancelled or failed by user',
      errorCode = '',
      errorSource = '',
      errorStep = '',
      planId = '',
      planName = '',
      billingCycle = 'monthly',
    } = req.body;

    const user = req.user;
    const failureTxnId = `FAIL_${(orderId || 'TXN').replace(/[^a-zA-Z0-9_-]/g, '')}_${Date.now()}_${Math.floor(1000 + Math.random() * 9000)}`;
    const fullReason = [
      reason,
      errorCode ? `Code: ${errorCode}` : '',
      errorSource ? `Source: ${errorSource}` : '',
      errorStep ? `Step: ${errorStep}` : '',
    ].filter(Boolean).join(' | ');

    if (category === 'SUBSCRIPTION' || category === 'SELLER_LISTING') {
      const SubscriptionTransaction = require('../models/SubscriptionTransaction');
      try {
        await SubscriptionTransaction.create({
          user: user._id,
          userName: user.name || 'Member',
          userRole: user.role || 'USER',
          userEmail: user.email || '',
          planName:
            category === 'SELLER_LISTING'
              ? `Pay-Per-Listing Fee (₹${amountPaid || 99})`
              : planName || (user.role === 'SELLER' ? 'Seller Direct Lead Pass' : 'Mediator Plan'),
          billingCycle: category === 'SELLER_LISTING' ? 'pay_per_listing' : billingCycle || 'monthly',
          amountPaid: Number(amountPaid) || 0,
          currency: 'INR',
          transactionStatus: 'failed',
          paymentMethod: 'Razorpay Online Gateway',
          transactionId: failureTxnId,
          purchaseDate: new Date(),
          notes: `Payment Failed/Cancelled: ${fullReason}`,
        });
      } catch (err) {
        console.warn('Non-critical failed subscription log error:', err.message);
      }
    } else {
      let durationDays = 7;
      if (durationPlan === '1_month' || durationPlan === 'month') {
        durationDays = 30;
      }

      const failedPromotion = new PromotionRequest({
        mediator: user._id,
        promotionCategory: category === 'SOCIAL_MEDIA' ? 'SOCIAL_MEDIA' : 'TOP_LISTING',
        promotionType: category === 'SOCIAL_MEDIA' ? 'SOCIAL_MEDIA' : 'TOP_LIST_LANDING',
        topListingScope: topListingScope === 'overall' ? 'overall' : 'district_wise',
        selectedDistrict: topListingScope === 'overall' ? '' : selectedDistrict,
        durationPlan: durationPlan === '1_month' ? '1_month' : '1_week',
        durationDays: category === 'SOCIAL_MEDIA' ? 0 : durationDays,
        socialMediaPlanId,
        socialMediaPlanName,
        socialMediaServices: Array.isArray(socialMediaServices) ? socialMediaServices : [],
        property: propertyId || null,
        amountPaid: Number(amountPaid) || 0,
        paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT_FAILED',
        transactionId: failureTxnId,
        status: 'failed',
        startDate: null,
        endDate: null,
        adminNotes: `Payment Unsuccessful: ${fullReason}. Property was NOT promoted.`,
      });

      await failedPromotion.save();
    }

    return sendSuccess(res, 'Failed payment diagnostic information recorded', { recorded: true });
  } catch (error) {
    console.error('Error recording failed payment:', error.message);
    return sendError(res, error.message || 'Failed to record payment info', 500);
  }
};

/**
 * @desc    Razorpay Webhook Handler
 * @route   POST /api/payment/webhook
 * @access  Public
 */
const razorpayWebhook = async (req, res, next) => {
  try {
    const webhookSecret = process.env.RAZORPAY_WEBHOOK_SECRET;
    if (webhookSecret) {
      const signature = req.headers['x-razorpay-signature'];
      const body = JSON.stringify(req.body);
      const expectedSignature = crypto.createHmac('sha256', webhookSecret).update(body).digest('hex');
      if (signature !== expectedSignature) {
        return res.status(400).json({ status: 'ERROR', message: 'Invalid webhook signature' });
      }
    }

    const event = req.body;
    const eventType = event ? event.event : '';
    console.log('[Razorpay Webhook] Event received:', eventType);

    if (eventType === 'payment.captured' || eventType === 'order.paid') {
      const payment = event.payload?.payment?.entity || {};
      const notes = payment.notes || {};
      const txnId = payment.id || '';
      const orderId = payment.order_id || '';

      console.log(`[Razorpay Webhook] Processing ${eventType} for txnId: ${txnId}, orderId: ${orderId}`);

      // Handle Subscription auto-fulfillment via webhook fallback
      if (notes.category === 'SUBSCRIPTION' && notes.userId) {
        const { User } = require('../models/User');
        const SubscriptionTransaction = require('../models/SubscriptionTransaction');

        const existingTxn = await SubscriptionTransaction.findOne({
          transactionId: txnId,
          transactionStatus: 'success',
        });

        if (!existingTxn) {
          const user = await User.findById(notes.userId);
          if (user) {
            const isAnnual = notes.billingCycle === 'annual';
            const durationDays = isAnnual ? 365 : 30;
            const now = new Date();
            const endDate = new Date(now.getTime() + durationDays * 24 * 60 * 60 * 1000);

            user.subscription = {
              planId: notes.planId || 'starter',
              planName: notes.planName || 'Plan Subscription',
              billingCycle: isAnnual ? 'annual' : 'monthly',
              status: 'active',
              startDate: now,
              endDate,
              amountPaid: payment.amount ? payment.amount / 100 : 0,
              transactionId: txnId,
              paymentReceipt: 'RAZORPAY_ONLINE_PAYMENT',
              submittedAt: now,
              notes: `Auto-fulfilled via Razorpay Webhook on ${now.toISOString()}`,
            };

            await user.save();

            await SubscriptionTransaction.create({
              user: user._id,
              userName: user.name || 'Member',
              userRole: user.role || 'USER',
              userEmail: user.email || '',
              planName: user.subscription.planName,
              billingCycle: user.subscription.billingCycle,
              amountPaid: payment.amount ? payment.amount / 100 : 0,
              currency: 'INR',
              transactionStatus: 'success',
              paymentMethod: 'Razorpay Online Gateway',
              transactionId: txnId,
              purchaseDate: now,
            });
            console.log(`[Razorpay Webhook] Successfully auto-activated subscription for user: ${user._id}`);
          }
        }
      }

      // Handle Group Registration auto-fulfillment via webhook fallback
      if (notes.category === 'GROUP_REGISTRATION' && notes.groupRegistrationId) {
        const GroupRegistration = require('../models/GroupRegistration');
        const reg = await GroupRegistration.findById(notes.groupRegistrationId);
        if (reg && reg.paymentStatus !== 'success') {
          reg.paymentStatus = 'success';
          reg.razorpayOrderId = orderId || reg.razorpayOrderId;
          reg.razorpayPaymentId = txnId || reg.razorpayPaymentId;
          reg.failureReason = '';
          reg.paidAt = new Date();
          await reg.save();
          console.log(`[Razorpay Webhook] Auto-marked GroupRegistration ${reg._id} as success.`);
        }
      }
    }

    return res.status(200).json({ status: 'OK' });
  } catch (error) {
    console.error('[Razorpay Webhook] Error:', error.message);
    return res.status(200).json({ status: 'ERROR', message: error.message });
  }
};

module.exports = {
  createPaymentOrder,
  verifyPayment,
  createSubscriptionOrder,
  verifySubscriptionPayment,
  recordFailedPayment,
  razorpayWebhook,
  // Helper functions
  createRazorpayOrderDirect,
  verifyRazorpayPaymentDirect,
  verifyRazorpaySignature,
  getRazorpayInstance,
  isRazorpayConfigured,
  RAZORPAY_KEY_ID,
  // Aliases for full backwards compatibility
  createCashfreeOrder: createPaymentOrder,
  verifyCashfreePayment: verifyPayment,
  cashfreeWebhook: razorpayWebhook,
  cashfreeApiRequest: async () => { throw new Error('Cashfree has been removed. Razorpay is active.'); },
  CASHFREE_ENV: RAZORPAY_KEY_ID.startsWith('rzp_live') ? 'PRODUCTION' : 'SANDBOX',
};

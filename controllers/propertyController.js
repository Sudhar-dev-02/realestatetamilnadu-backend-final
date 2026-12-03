const mongoose = require('mongoose');
const jwt = require('jsonwebtoken');
const { Property } = require('../models/Property');
const PropertyEnquiry = require('../models/PropertyEnquiry');
const PromotionSetting = require('../models/PromotionSetting');
const SubscriptionTransaction = require('../models/SubscriptionTransaction');
const { User, ROLES } = require('../models/User');
const authService = require('../services/authService');
const {
  recordPropertyVisitNotification,
  recordPropertyInterestNotification,
} = require('../services/notificationService');
const { sendSuccess, sendError, sendPaginated } = require('../utils/apiResponse');
const { createRazorpayOrderDirect, verifyRazorpayPaymentDirect, RAZORPAY_KEY_ID } = require('./paymentController');

const escapeRegex = (string) => {
  return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
};

/**
 * @desc    Get Public Available Property Listings (with filters & search)
 * @route   GET /api/properties
 * @access  Public
 */
const getPublicProperties = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 12;
    const skip = (page - 1) * limit;

    const query = { status: 'available' };

    const andConditions = [];

    // Exclude properties belonging to unverified mediators (either as mediator or as seller)
    const unverifiedMediators = await User.find({ role: 'MEDIATOR', isVerified: false }).select('_id').lean();
    if (unverifiedMediators && unverifiedMediators.length > 0) {
      const unverifiedIds = unverifiedMediators.map((u) => u._id);
      andConditions.push({ mediator: { $nin: unverifiedIds } });
      andConditions.push({ seller: { $nin: unverifiedIds } });
    }

    // Exclude free properties that have expired
    const promoSettings = await PromotionSetting.findOne() || {};
    const freeValidityDays = promoSettings.sellerListingSettings?.freeListingValidityDays ?? 30;
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() - freeValidityDays);
    
    andConditions.push({
      $or: [
        { 'listingPayment.isPaid': true },
        { createdAt: { $gte: expiryDate } }
      ]
    });

    // Filter by purpose ('forSale' | 'forRent')
    if (req.query.purpose && req.query.purpose !== 'all') {
      query.purpose = req.query.purpose;
    }

    // Filter by propertyType
    if (req.query.propertyType && req.query.propertyType !== 'All Types') {
      query.propertyType = req.query.propertyType;
    }

    // Filter by location / city / address / state / district
    if (req.query.location && String(req.query.location).trim()) {
      const locClean = escapeRegex(String(req.query.location).trim());
      const locRegex = new RegExp(locClean, 'i');
      andConditions.push({
        $or: [
          { city: locRegex },
          { address: locRegex },
          { state: locRegex },
          { 'topListing.district': locRegex },
        ],
      });
    }

    // Keyword search in title, description, address, city, propertyType, propertyId
    if (req.query.keyword && String(req.query.keyword).trim()) {
      const kwClean = escapeRegex(String(req.query.keyword).trim());
      const kwRegex = new RegExp(kwClean, 'i');
      andConditions.push({
        $or: [
          { propertyId: kwRegex },
          { title: kwRegex },
          { description: kwRegex },
          { address: kwRegex },
          { city: kwRegex },
          { propertyType: kwRegex },
        ],
      });
    }

    // Filter by price range
    if (req.query.minPrice !== undefined || req.query.maxPrice !== undefined) {
      const priceFilter = {};
      if (req.query.minPrice !== undefined && req.query.minPrice !== '') {
        priceFilter.$gte = Number(req.query.minPrice);
      }
      if (req.query.maxPrice !== undefined && req.query.maxPrice !== '') {
        priceFilter.$lte = Number(req.query.maxPrice);
      }
      if (Object.keys(priceFilter).length > 0) {
        query.price = priceFilter;
      }
    }

    // Filter by sqft / size
    if (req.query.minSize !== undefined || req.query.maxSize !== undefined) {
      query.sqft = {};
      if (req.query.minSize !== undefined && req.query.minSize !== '') {
        query.sqft.$gte = Number(req.query.minSize);
      }
      if (req.query.maxSize !== undefined && req.query.maxSize !== '') {
        query.sqft.$lte = Number(req.query.maxSize);
      }
    }

    // Filter by bedrooms
    if (req.query.beds && req.query.beds !== 'Any') {
      query.beds = Number(req.query.beds);
    }

    // Filter by bathrooms
    if (req.query.baths && req.query.baths !== 'Any') {
      query.baths = Number(req.query.baths);
    }

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    // Sorting: Top-listed properties appear first (Overall, then District-Wise), followed by featured/requested sort
    let sortOptions = { 'topListing.isActive': -1, 'topListing.scope': -1, featured: -1, createdAt: -1 };
    if (req.query.sortBy === 'priceAsc') sortOptions = { 'topListing.isActive': -1, 'topListing.scope': -1, price: 1 };
    if (req.query.sortBy === 'priceDesc') sortOptions = { 'topListing.isActive': -1, 'topListing.scope': -1, price: -1 };
    if (req.query.sortBy === 'featured') sortOptions = { 'topListing.isActive': -1, 'topListing.scope': -1, featured: -1, createdAt: -1 };
    if (req.query.sortBy === 'newest') sortOptions = { 'topListing.isActive': -1, 'topListing.scope': -1, createdAt: -1 };

    // Parallelize count and query with projection to avoid returning massive unneeded fields
    const [total, rawProperties] = await Promise.all([
      Property.countDocuments(query),
      Property.find(query)
        .select(
          'propertyId title price propertyType purpose city address district images beds baths sqft landArea landUnit featured topListing seller mediator ownerName contactPhone createdAt status'
        )
        .populate('seller', 'name email phone profile.avatar')
        .populate('mediator', 'name email phone referralCode')
        .sort(sortOptions)
        .skip(skip)
        .limit(limit)
        .lean(),
    ]);

    const now = new Date();
    const formattedList = rawProperties.map((prop) => {
      const p = { ...prop };
      // Check top listing expiry dynamically without database write contention
      if (p.topListing && p.topListing.isActive && p.topListing.endDate && new Date(p.topListing.endDate) < now) {
        p.topListing = { ...p.topListing, isActive: false };
      }
      if (!p.propertyId || p.propertyId.startsWith('RTN-PROP-')) {
        p.propertyId = `RETN-PROP-${p._id.toString().slice(-6).toUpperCase()}`;
      }
      return p;
    });

    return sendPaginated(
      res,
      'Properties retrieved successfully',
      formattedList,
      total,
      page,
      limit
    );
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Single Property by ID
 * @route   GET /api/properties/:id
 * @access  Public
 */
const getPublicPropertyById = async (req, res, next) => {
  try {
    const rawId = (req.params.id || '').trim();
    const queryConditions = [{ propertyId: rawId }];
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      queryConditions.push({ _id: rawId });
    }

    const property = await Property.findOne({ $or: queryConditions })
      .populate({
        path: 'seller',
        select: 'name email phone role isVerified referredBy profile sellerPlan subscription',
        populate: {
          path: 'referredBy',
          select: 'name email phone referralCode profile role isVerified',
        },
      })
      .populate('mediator', 'name email phone referralCode profile role isVerified');

    if (!property) {
      return sendError(res, 'Property listing not found', 404);
    }

    // If property belongs to an unverified mediator, hide it
    if (property.mediator && property.mediator.isVerified === false) {
      return sendError(res, 'This property listing is currently unavailable (Mediator Verification Pending)', 403);
    }

    // Check if free property has expired
    const promoSettings = await PromotionSetting.findOne() || {};
    const freeValidityDays = promoSettings.sellerListingSettings?.freeListingValidityDays ?? 30;
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() - freeValidityDays);
    
    const isPaid = property.listingPayment?.isPaid === true;
    if (!isPaid && property.createdAt < expiryDate) {
      return sendError(res, 'This property listing has expired. The seller needs to renew it to make it public.', 403);
    }

    // Fetch Super Admin details for fallback display
    const adminUser = await User.findOne({ role: 'SUPER_ADMIN' }).select(
      'name email phone profile'
    );

    const propertyObj = property.toObject();
    if (!propertyObj.propertyId || propertyObj.propertyId.startsWith('RTN-PROP-')) {
      propertyObj.propertyId = `RETN-PROP-${property._id.toString().slice(-6).toUpperCase()}`;
      // Persist to document in background
      Property.findByIdAndUpdate(property._id, { propertyId: propertyObj.propertyId }).exec();
    }

    const adminContact = adminUser
      ? {
        _id: adminUser._id,
        name: adminUser.name || 'Platform Super Admin',
        email: adminUser.email || 'admin@realestatetn.com',
        phone: adminUser.phone || '+91 98765 43210',
        avatar: adminUser.profile?.avatar || '/images/avatar/admin-avatar.jpg',
        agencyName: 'Real Estate Tamil Nadu Official Support',
        role: 'SUPER_ADMIN',
        isVerified: true,
      }
      : {
        name: 'Platform Super Admin',
        email: 'admin@realestatetn.com',
        phone: '+91 98765 43210',
        avatar: '/images/avatar/admin-avatar.jpg',
        agencyName: 'Real Estate Tamil Nadu Official Support',
        role: 'SUPER_ADMIN',
        isVerified: true,
      };

    propertyObj.adminContact = adminContact;

    // All Sellers have their direct contact details UNLOCKED (Pay-Per-Listing Model)
    const seller = property.seller;
    propertyObj.isSellerPremium = true;

    // Prioritize custom seller/owner contact info entered during listing (e.g. by Super Admin)
    const resolvedContactName = (property.ownerName && property.ownerName.trim())
      ? property.ownerName.trim()
      : (seller?.name ? seller.name.replace(/\(Seller under.*?\)/gi, '').trim() : 'Property Owner');

    const resolvedContactPhone = (property.contactPhone && property.contactPhone.trim())
      ? property.contactPhone.trim()
      : (seller?.phone || adminContact.phone || '');

    if (seller) {
      propertyObj.contactPersonType = 'SELLER';
      propertyObj.isDirectSellerContact = true;
      propertyObj.contactPerson = {
        _id: seller._id,
        name: resolvedContactName,
        email: '', // Never show seller email publicly as requested
        phone: resolvedContactPhone,
        avatar: seller.profile?.avatar || '/images/avatar/default-user.jpg',
        role: 'SELLER',
        isVerified: true,
        sellerCode: seller.referralCode || `RTN-SEL-${seller._id.toString().slice(-5).toUpperCase()}`,
        isPremium: true,
      };

      if (propertyObj.seller) {
        propertyObj.seller.isContactLocked = false;
        propertyObj.seller.name = resolvedContactName;
        propertyObj.seller.phone = resolvedContactPhone;
        propertyObj.seller.email = '';
      }
    } else {
      propertyObj.contactPersonType = 'SUPER_ADMIN';
      propertyObj.isDirectSellerContact = false;
      propertyObj.contactPerson = {
        ...adminContact,
        name: resolvedContactName,
        phone: resolvedContactPhone,
        email: '',
      };
    }

    // Track property visit & update mediator/seller LinkedIn-style notification asynchronously
    recordPropertyVisitNotification(property).catch(() => {});

    return sendSuccess(res, 'Property details retrieved', propertyObj);
  } catch (error) {
    next(error);
  }
};

const addPropertyReview = async (req, res, next) => {
  try {
    const { name, rating, comment } = req.body;
    if (!name || !rating || !comment) {
      return sendError(res, 'Please provide name, rating, and comment', 400);
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      return sendError(res, 'Property listing not found', 404);
    }

    property.reviews.push({
      name: name.trim(),
      rating: Number(rating),
      comment: comment.trim(),
      avatar: '/images/avatar/avt-png1.png',
      date: new Date()
    });

    await property.save();

    return sendSuccess(res, 'Review added successfully', property.reviews, 201);
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Mark Property as Interested by Buyer
 * @route   POST /api/properties/:id/interest
 * @access  Public
 */
const markPropertyInterested = async (req, res, next) => {
  try {
    const { buyerName, buyerPhone, buyerEmail } = req.body || {};

    if (!buyerName || !buyerPhone) {
      return sendError(res, 'Please provide your name and phone number', 400);
    }

    const cleanPhone = buyerPhone.toString().replace(/[\s\-\(\)]/g, '');
    const indianPhoneRegex = /^(?:\+91|91|0)?[6-9]\d{9}$/;
    if (!indianPhoneRegex.test(cleanPhone)) {
      return sendError(res, 'Please enter a valid 10-digit Indian phone number starting with 6, 7, 8, or 9', 400);
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      return sendError(res, 'Property listing not found', 404);
    }

    const sellerUser = await User.findById(property.seller);
    let mediatorId = property.mediator || null;
    if (!mediatorId && sellerUser) {
      if (sellerUser.role === 'MEDIATOR') {
        mediatorId = sellerUser._id;
      } else if (sellerUser.referredBy) {
        mediatorId = sellerUser.referredBy;
      }
    }

    const name = buyerName.trim();
    const phone = cleanPhone;

    // Check if interest already exists for this property
    const query = {
      property: property._id,
      type: 'INTEREST',
    };

    if (req.user) {
      query.buyer = req.user._id;
    } else {
      query.buyerPhone = phone;
    }

    const existing = await PropertyEnquiry.findOne(query);

    if (existing) {
      // Undo/Unmark interest if already marked
      await PropertyEnquiry.findByIdAndDelete(existing._id);
      return sendSuccess(res, 'Interest unmarked successfully.', { isInterested: false }, 200);
    }

    const enquiry = await PropertyEnquiry.create({
      property: property._id,
      seller: property.seller,
      mediator: mediatorId,
      buyer: req.user ? req.user._id : null,
      buyerName: name,
      buyerEmail: buyerEmail ? buyerEmail.trim().toLowerCase() : '',
      buyerPhone: phone,
      type: 'INTEREST',
      message: 'Buyer expressed interest in this property.',
      status: 'NEW',
    });

    // Update LinkedIn-style interest notification + unlock CTA for mediator & seller
    recordPropertyInterestNotification(property, name, 'INTEREST').catch(() => {});

    return sendSuccess(res, 'Marked as interested! The seller and mediator have been notified.', { isInterested: true, enquiry }, 201);
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Unmark Property Interest by Buyer
 * @route   DELETE /api/properties/:id/interest
 * @access  Public
 */
const unmarkPropertyInterested = async (req, res, next) => {
  try {
    const { buyerEmail, buyerPhone } = req.body || {};
    const query = {
      property: req.params.id,
      type: 'INTEREST',
    };

    if (req.user) {
      query.buyer = req.user._id;
    } else if (buyerEmail || buyerPhone) {
      query.$or = [{ buyerEmail }, { buyerPhone }];
    }

    await PropertyEnquiry.deleteMany(query);
    return sendSuccess(res, 'Interest unmarked successfully.', { isInterested: false }, 200);
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Submit Property Enquiry by Buyer
 * @route   POST /api/properties/:id/enquire
 * @access  Public
 */
const submitPropertyEnquiry = async (req, res, next) => {
  try {
    const { buyerName, buyerEmail, buyerPhone, message } = req.body;

    if (!buyerName || !buyerPhone) {
      return sendError(res, 'Please provide your name and phone number', 400);
    }

    const cleanPhone = buyerPhone.toString().replace(/[\s\-\(\)]/g, '');
    const indianPhoneRegex = /^(?:\+91|91|0)?[6-9]\d{9}$/;
    if (!indianPhoneRegex.test(cleanPhone)) {
      return sendError(res, 'Please enter a valid 10-digit Indian phone number starting with 6, 7, 8, or 9', 400);
    }

    const property = await Property.findById(req.params.id);
    if (!property) {
      return sendError(res, 'Property listing not found', 404);
    }

    const enquiry = await PropertyEnquiry.create({
      property: property._id,
      seller: property.seller,
      mediator: property.mediator || null,
      buyer: req.user ? req.user._id : null,
      buyerName: buyerName.trim(),
      buyerEmail: buyerEmail ? buyerEmail.trim().toLowerCase() : '',
      buyerPhone: buyerPhone.trim(),
      type: 'ENQUIRY',
      message: message ? message.trim() : 'I would like more information about this property.',
      status: 'NEW',
    });

    // Update LinkedIn-style enquiry notification + unlock CTA for mediator & seller
    recordPropertyInterestNotification(property, buyerName.trim(), 'ENQUIRY').catch(() => {});

    return sendSuccess(res, 'Enquiry submitted successfully! The property agent will contact you shortly.', enquiry, 201);
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Submit Property by Public Visitor / Unassigned Seller (or logged in user)
 * @route   POST /api/properties/submit-public
 * @access  Public
 */
const submitPublicProperty = async (req, res, next) => {
  try {
    const { propertyData, sellerData } = req.body;

    if (!propertyData) {
      return sendError(res, 'Please provide property details.', 400);
    }

    let sellerUser = req.user;
    let authToken = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : null;

    // If request has token but req.user was not populated yet (e.g. from optional middleware)
    if (!sellerUser && authToken) {
      try {
        if (process.env.JWT_SECRET) {
          const decoded = jwt.verify(authToken, process.env.JWT_SECRET);
          const found = await User.findById(decoded.id).select('-password');
          if (found && found.isActive) {
            sellerUser = found;
          }
        }
      } catch (e) {
        // Token invalid or expired, continue as guest
      }
    }

    // If not logged in, handle Google User or manual seller registration
    if (!sellerUser) {
      const { googleUserData, sellerData } = req.body;

      if (googleUserData && googleUserData.email) {
        // Authenticate / Register via Google
        const cleanEmail = googleUserData.email.toLowerCase().trim();
        const existingUser = await User.findOne({ email: { $regex: new RegExp('^' + cleanEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } }).populate('referredBy', 'name email phone referralCode');

        if (existingUser) {
          if (!existingUser.isActive) {
            return sendError(res, 'Your account has been deactivated. Please contact platform support.', 403);
          }
          let needSave = false;
          if ((!existingUser.phone || existingUser.phone.trim() === '') && propertyData.contactPhone) {
            existingUser.phone = propertyData.contactPhone.trim();
            needSave = true;
          }
          if (propertyData.ownerName && propertyData.ownerName.trim() && (!existingUser.name || existingUser.name === 'Property Seller')) {
            existingUser.name = propertyData.ownerName.trim();
            needSave = true;
          }
          if (needSave) {
            await existingUser.save();
          }
          sellerUser = existingUser;
          authToken = existingUser.getSignedJwtToken();
        } else {
          // Register brand new Unassigned Seller (role: 'SELLER', referredBy: null)
          let registered = null;
          try {
            if (googleUserData.accessToken || googleUserData.token || googleUserData.googleAuthToken) {
              registered = await authService.googleRegister({
                name: googleUserData.name || propertyData.ownerName || 'Property Seller',
                email: cleanEmail,
                role: 'SELLER',
                phone: propertyData.contactPhone || googleUserData.phone || '',
                avatar: googleUserData.avatar || '/images/avatar/default-user.jpg',
                googleId: googleUserData.googleId || '',
                accessToken: googleUserData.accessToken,
                token: googleUserData.token,
                googleAuthToken: googleUserData.googleAuthToken,
              });
            }
          } catch (regErr) {
            console.warn('[submitPublicProperty] authService.googleRegister notice:', regErr.message);
          }

          if (!registered || !registered.user) {
            const crypto = require('crypto');
            const randomPassword = crypto.randomBytes(16).toString('hex') + 'A1!';
            const newSeller = await User.create({
              name: (googleUserData.name || propertyData.ownerName || 'Property Seller').trim(),
              email: cleanEmail,
              password: randomPassword,
              role: 'SELLER',
              phone: (propertyData.contactPhone || googleUserData.phone || '').trim(),
              referralCode: null,
              referredBy: null, // UNASSIGNED SELLER (no mediator assigned, directly managed by Super Admin)
              profile: {
                avatar: googleUserData.avatar || '/images/avatar/default-user.jpg',
                city: propertyData.district || 'Tamil Nadu',
                state: 'Tamil Nadu',
              },
              isActive: true,
            });
            registered = {
              user: newSeller,
              token: newSeller.getSignedJwtToken(),
            };
          }

          sellerUser = registered.user;
          authToken = registered.token;
        }
      } else if (sellerData) {
        const { name, email, phone, password } = sellerData;
        if (!name || !email || !phone || !password) {
          return sendError(res, 'Name, email, phone number, and password are required to create your seller account.', 400);
        }

        // Check if user already exists
        const existingUser = await User.findOne({ email: { $regex: new RegExp('^' + email.toLowerCase().trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '$', 'i') } });
        if (existingUser) {
          const isMatch = await existingUser.matchPassword(password);
          if (isMatch) {
            sellerUser = existingUser;
            authToken = existingUser.getSignedJwtToken();
          } else {
            return sendError(res, 'An account with this email already exists. Please enter your correct password or log in first.', 400);
          }
        } else {
          // Register brand new Unassigned Seller (referredBy: null)
          const registered = await authService.registerSeller({
            name: name.trim(),
            email: email.toLowerCase().trim(),
            phone: phone.trim(),
            password,
            referralCode: null,
            profile: {
              city: propertyData.city || propertyData.district || 'Tamil Nadu',
              state: 'Tamil Nadu',
            },
          });
          sellerUser = registered.user;
          authToken = registered.token;
        }
      } else {
        return sendError(res, 'Please sign in with Google or provide seller details to publish your property.', 400);
      }
    }


    // Check Seller Listing Quota (Pay-Per-Listing Model)
    let settings = await PromotionSetting.findOne();
    if (!settings) {
      settings = await PromotionSetting.create({});
    }

    const freeLimit =
      settings.sellerListingSettings?.freeListingLimit !== undefined
        ? settings.sellerListingSettings.freeListingLimit
        : 1;
    const paidFee =
      settings.sellerListingSettings?.paidListingFee !== undefined
        ? settings.sellerListingSettings.paidListingFee
        : 99;

    const existingCount = await Property.countDocuments({ seller: sellerUser._id });
    const isPaymentRequired = existingCount >= freeLimit;

    const { paymentDetails } = req.body;
    let listingPaymentData = {
      isPaid: false,
      amountPaid: 0,
      transactionId: '',
      paymentDate: null,
    };
    let txId = '';
    let amountPaid = 0;

    if (isPaymentRequired) {
      if (
        !paymentDetails ||
        (!paymentDetails.transactionId &&
          !paymentDetails.orderId &&
          !paymentDetails.paymentId &&
          !paymentDetails.isFreeOverride)
      ) {
        // Generate Razorpay Order for ₹paidFee listing charge
        const receipt = `lst_${sellerUser._id.toString().slice(-6)}_${Date.now()}`.slice(0, 40);
        let rawPhone = sellerUser.phone ? String(sellerUser.phone).replace(/\D/g, '') : '';
        if (rawPhone.length < 10) rawPhone = '9999999999';
        else if (rawPhone.length > 10) rawPhone = rawPhone.slice(-10);

        let razorpayOrder = null;
        try {
          razorpayOrder = await createRazorpayOrderDirect({
            amount: Number(paidFee) || 99,
            receipt,
            notes: {
              category: 'SELLER_LISTING',
              userId: sellerUser._id.toString(),
              userName: sellerUser.name || 'Property Seller',
              userEmail: sellerUser.email || 'seller@realestatetamilnadu.com',
              userPhone: rawPhone,
            },
          });
        } catch (rzpErr) {
          console.error('[submitPublicProperty] Razorpay Order creation notice:', rzpErr.message);
          return sendError(res, `Failed to initialize Razorpay payment: ${rzpErr.message}`, 500);
        }

        return res.status(402).json({
          success: false,
          paymentRequired: true,
          message: `Please complete the ₹${paidFee} listing payment via Razorpay to publish your property.`,
          razorpayOrder,
          token: authToken,
          user: {
            _id: sellerUser._id,
            name: sellerUser.name,
            email: sellerUser.email,
            phone: sellerUser.phone,
            role: sellerUser.role || 'SELLER',
          },
          data: {
            currentCount: existingCount,
            freeLimit,
            paidFee,
            razorpayOrder,
          },
        });
      }

      // Valid payment provided
      txId =
        paymentDetails.paymentId ||
        paymentDetails.transactionId ||
        paymentDetails.orderId ||
        `TXN-LST-${Date.now()}`;
      amountPaid = Number(paymentDetails.amountPaid) || paidFee;

      // Verify status directly with Razorpay if orderId or paymentId is provided
      if ((paymentDetails.orderId || paymentDetails.paymentId) && !paymentDetails.isFreeOverride) {
        const orderId = paymentDetails.orderId ? String(paymentDetails.orderId).trim() : '';
        const paymentId = paymentDetails.paymentId ? String(paymentDetails.paymentId).trim() : '';
        const signature = paymentDetails.signature ? String(paymentDetails.signature).trim() : '';
        try {
          const verification = await verifyRazorpayPaymentDirect({ orderId, paymentId, signature });
          if (!verification.success) {
            return sendError(res, verification.error || 'Payment gateway verification failed on Razorpay.', 400);
          }
          if (verification.txnId) {
            txId = String(verification.txnId);
          }
        } catch (vErr) {
          console.error('[submitPublicProperty] Razorpay verification failed:', vErr.message);
          return sendError(res, `Payment gateway verification failed: ${vErr.message}`, 400);
        }
      }

      listingPaymentData = {
        isPaid: true,
        amountPaid,
        transactionId: txId,
        paymentDate: new Date(),
        paymentMethod: paymentDetails.paymentMethod || 'Razorpay PG',
      };
    }

    // Validate and build property fields
    const title = propertyData.title || propertyData.plotName || 'Plot / Property Listing';
    const price = Number(propertyData.price);
    if (isNaN(price) || price < 0) {
      return sendError(res, 'Please provide a valid property price.', 400);
    }

    let images = [];
    if (Array.isArray(propertyData.images) && propertyData.images.length > 0) {
      const seen = new Set();
      images = propertyData.images
        .filter((img) => img && typeof img === 'string' && img.trim() !== '')
        .map((img) => img.trim().replace(/\\/g, '/'))
        .filter((img) => {
          if (seen.has(img)) return false;
          seen.add(img);
          return true;
        });
    } else if (propertyData.imageUrl && typeof propertyData.imageUrl === 'string') {
      images = [propertyData.imageUrl.trim().replace(/\\/g, '/')];
    }

    if (images.length === 0) {
      return sendError(res, 'Please upload at least one property photo.', 400);
    }

    const city = propertyData.city || propertyData.district || 'Tamil Nadu';
    const address = propertyData.address || propertyData.locality || propertyData.location || city;
    const propertyType = propertyData.propertyType || 'Plot';
    const sqft = Number(propertyData.sqft) || Number(propertyData.landArea) || Number(propertyData.size) || 0;

    let cleanPurpose = propertyData.purpose || 'forSale';
    if (cleanPurpose === 'For Sale' || cleanPurpose === 'forSale') cleanPurpose = 'forSale';
    else if (cleanPurpose === 'For Rent' || cleanPurpose === 'forRent') cleanPurpose = 'forRent';
    else if (cleanPurpose === 'Lease' || cleanPurpose === 'lease') cleanPurpose = 'forSale';

    let cleanLandUnit = propertyData.landUnit || 'sqft';
    const lu = String(cleanLandUnit).toLowerCase().replace(/[^a-z]/g, '');
    if (lu.includes('sq') || lu.includes('ft')) cleanLandUnit = 'sqft';
    else if (lu.includes('cent')) cleanLandUnit = 'cent';
    else if (lu.includes('acre')) cleanLandUnit = 'acre';
    else if (lu.includes('ground')) cleanLandUnit = 'ground';

    const isPlotOrLand = ['Plot', 'Land', 'Agricultural Land', 'Residential Plot'].includes(propertyType);
    const sqftVal = Number(propertyData.sqft) || (!isPlotOrLand ? (Number(propertyData.landArea) || 0) : 0);
    const landAreaVal = Number(propertyData.landArea) || (isPlotOrLand ? (Number(propertyData.sqft) || 0) : 0);

    const rawAmenities = propertyData.amenities;
    const amenitiesArr = Array.isArray(rawAmenities)
      ? rawAmenities.map((a) => (typeof a === 'string' ? a.trim() : String(a))).filter(Boolean)
      : typeof rawAmenities === 'string' && rawAmenities.trim()
      ? rawAmenities.split(',').map((a) => a.trim()).filter(Boolean)
      : [];

    const newProperty = await Property.create({
      ...propertyData,
      title: title.trim(),
      propertyType,
      purpose: cleanPurpose,
      price,
      priceFormatted: `₹ ${price.toLocaleString('en-IN')}`,
      address: address.trim(),
      city: city.trim(),
      state: 'Tamil Nadu',
      pincode: propertyData.pincode || '',
      beds: isPlotOrLand || ['Commercial', 'Office', 'Office Space'].includes(propertyType) ? 0 : (Number(propertyData.beds) || 0),
      baths: isPlotOrLand ? 0 : (Number(propertyData.baths) || 0),
      sqft: sqftVal,
      landArea: landAreaVal,
      landUnit: cleanLandUnit,
      floorNo: propertyData.floorNo ? String(propertyData.floorNo).trim() : '',
      totalFloors: propertyData.totalFloors ? String(propertyData.totalFloors).trim() : '',
      furnishing: propertyData.furnishing ? String(propertyData.furnishing).trim() : '',
      images,
      ownerName: (propertyData.ownerName || sellerUser.name || '').trim(),
      contactPhone: (propertyData.contactPhone || sellerUser.phone || '').trim(),
      district: (propertyData.district || city || '').trim(),
      locality: (propertyData.locality || address || '').trim(),
      roadWidth: propertyData.roadWidth || '',
      facingDirection: propertyData.facingDirection || '',
      approvalStatus: propertyData.approvalStatus || '',
      priceNegotiable: propertyData.priceNegotiable || 'Yes',
      documents: Array.isArray(propertyData.documents) ? propertyData.documents : [],
      cornerPlot: Boolean(propertyData.cornerPlot),
      gatedCommunity: Boolean(propertyData.gatedCommunity),
      waterAvailable: Boolean(propertyData.waterAvailable),
      electricityAvailable: Boolean(propertyData.electricityAvailable),
      amenities: amenitiesArr,
      videoUrl: propertyData.videoUrl ? String(propertyData.videoUrl).trim() : '',
      seller: sellerUser._id,
      mediator: sellerUser.referredBy || null,
      status: 'available',
      listingPayment: listingPaymentData,
    });

    if (isPaymentRequired && txId) {
      try {
        await SubscriptionTransaction.create({
          user: sellerUser._id,
          userName: sellerUser.name || 'Property Seller',
          userRole: 'SELLER',
          userEmail: sellerUser.email || '',
          planName: `Pay-Per-Listing Fee (₹${paidFee})`,
          billingCycle: 'pay_per_listing',
          amountPaid,
          currency: 'INR',
          transactionStatus: 'success',
          paymentMethod: paymentDetails.paymentMethod || 'Razorpay PG',
          transactionId: txId,
          property: newProperty._id,
          propertyTitle: newProperty.title,
          propertyCity: newProperty.city || newProperty.district,
          propertyType: newProperty.propertyType,
          purchaseDate: new Date(),
        });
      } catch (txErr) {
        console.warn('Listing transaction logging notice:', txErr.message);
      }
    }

    const isAssigned = !!sellerUser.referredBy;
    const adminContactInfo = {
      name: 'Platform Super Admin',
      phone: '+91 98765 43210',
      email: 'admin@realestatetn.com',
    };

    return sendSuccess(
      res,
      'Property submitted successfully!',
      {
        property: newProperty,
        user: {
          _id: sellerUser._id,
          name: sellerUser.name,
          email: sellerUser.email,
          phone: sellerUser.phone,
          role: sellerUser.role || 'SELLER',
        },
        seller: {
          _id: sellerUser._id,
          name: sellerUser.name,
          email: sellerUser.email,
          phone: sellerUser.phone,
          role: sellerUser.role || 'SELLER',
          sellerPlan: 'free',
          isAssignedToMediator: isAssigned,
        },
        listingQuota: {
          totalListed: existingCount + 1,
          freeLimit,
          isPaidListing: isPaymentRequired,
        },
        token: authToken,
        routingInfo: isAssigned
          ? 'Your listing has been assigned to your registered mediator for buyer enquiry management.'
          : 'Your listing is directly managed by Real Estate Tamil Nadu Super Admin.',
        adminContact: adminContactInfo,
      },
      201
    );
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Seller Listing Quota (Current property count vs Admin free listing limit)
 * @route   GET /api/properties/seller-listing-quota
 * @access  Public / Optional Auth
 */
const getSellerListingQuota = async (req, res, next) => {
  try {
    let settings = await PromotionSetting.findOne();
    if (!settings) {
      settings = await PromotionSetting.create({});
    }

    const freeLimit =
      settings.sellerListingSettings?.freeListingLimit !== undefined
        ? settings.sellerListingSettings.freeListingLimit
        : 1;
    const paidFee =
      settings.sellerListingSettings?.paidListingFee !== undefined
        ? settings.sellerListingSettings.paidListingFee
        : 99;

    let sellerUser = req.user;
    let authToken = req.headers.authorization?.startsWith('Bearer ')
      ? req.headers.authorization.split(' ')[1]
      : null;

    if (!sellerUser && authToken) {
      if (process.env.JWT_SECRET) {
        const decoded = jwt.verify(authToken, process.env.JWT_SECRET);
        sellerUser = await User.findById(decoded.id);
      }
    }

    if (!sellerUser && req.query.email) {
      sellerUser = await User.findOne({ email: req.query.email.trim().toLowerCase() });
    } else if (!sellerUser && req.query.phone) {
      sellerUser = await User.findOne({ phone: req.query.phone.trim() });
    }

    let currentCount = 0;
    if (sellerUser) {
      currentCount = await Property.countDocuments({ seller: sellerUser._id });
    }

    const isPaymentRequired = currentCount >= freeLimit;
    const remainingFree = Math.max(0, freeLimit - currentCount);

    return sendSuccess(res, 'Seller listing quota retrieved', {
      currentCount,
      freeLimit,
      remainingFree,
      paidFee,
      isPaymentRequired,
      qrCodeImage: settings.qrCodeImage || '',
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Public Verified Mediators List (with search, district & taluk filter, pagination)
 * @route   GET /api/properties/mediators-public
 * @access  Public
 */
const getPublicMediators = async (req, res, next) => {
  try {
    const page = parseInt(req.query.page, 10) || 1;
    const limit = parseInt(req.query.limit, 10) || 12;
    const skip = (page - 1) * limit;

    const query = {
      role: 'MEDIATOR',
      isActive: true,
      isVerified: true,
    };

    // Keyword search: mediator name, agencyName, referralCode/ID
    if (req.query.search && String(req.query.search).trim()) {
      const kw = escapeRegex(String(req.query.search).trim());
      const regex = new RegExp(kw, 'i');
      query.$or = [
        { name: regex },
        { 'profile.agencyName': regex },
        { referralCode: regex },
      ];
    }

    // District filter
    if (req.query.district && req.query.district !== 'all' && String(req.query.district).trim()) {
      const distRegex = new RegExp(escapeRegex(String(req.query.district).trim()), 'i');
      query.$and = query.$and || [];
      query.$and.push({
        $or: [
          { 'profile.primaryDistrict': distRegex },
          { 'profile.city': distRegex },
          { 'profile.address': distRegex },
        ],
      });
    }

    // Taluk filter
    if (req.query.taluk && req.query.taluk !== 'all' && String(req.query.taluk).trim()) {
      const talukRegex = new RegExp(`^${escapeRegex(String(req.query.taluk).trim())}$`, 'i');
      query['profile.serviceTaluks'] = { $in: [talukRegex] };
    }

    const sortOption = {};
    if (req.query.sortBy === 'oldest') {
      sortOption.createdAt = 1;
    } else if (req.query.sortBy === 'name') {
      sortOption.name = 1;
    } else {
      sortOption.createdAt = -1; // Default: Newest First
    }

    const total = await User.countDocuments(query);
    const mediators = await User.find(query)
      .select('_id name email phone profile referralCode isVerified createdAt')
      .sort(sortOption)
      .skip(skip)
      .limit(limit)
      .lean();

    const mediatorIds = mediators.map((m) => m._id);

    // Find all sellers referred by these mediators
    const sellers = await User.find({
      role: 'SELLER',
      referredBy: { $in: mediatorIds },
    }).select('_id referredBy').lean();

    const sellerToMediatorMap = {};
    const sellerIds = [];
    sellers.forEach((s) => {
      if (s.referredBy) {
        sellerToMediatorMap[s._id.toString()] = s.referredBy.toString();
        sellerIds.push(s._id);
      }
    });

    const allRelevantIds = [...mediatorIds, ...sellerIds];
    const properties = await Property.find({
      $or: [
        { mediator: { $in: mediatorIds } },
        { seller: { $in: allRelevantIds } },
      ],
      status: { $ne: 'inactive' },
    }).select('_id mediator seller').lean();

    const mediatorPropCounts = {};
    mediatorIds.forEach((id) => {
      mediatorPropCounts[id.toString()] = new Set();
    });

    properties.forEach((p) => {
      const pId = p._id.toString();
      if (p.mediator && mediatorPropCounts[p.mediator.toString()]) {
        mediatorPropCounts[p.mediator.toString()].add(pId);
      }
      if (p.seller) {
        const sId = p.seller.toString();
        if (mediatorPropCounts[sId]) {
          mediatorPropCounts[sId].add(pId);
        } else if (sellerToMediatorMap[sId] && mediatorPropCounts[sellerToMediatorMap[sId]]) {
          mediatorPropCounts[sellerToMediatorMap[sId]].add(pId);
        }
      }
    });

    const mediatorsWithStats = mediators.map((m) => {
      const count = mediatorPropCounts[m._id.toString()] ? mediatorPropCounts[m._id.toString()].size : 0;
      return {
        ...m,
        totalProperties: count,
        propertiesCount: count,
      };
    });

    // Accurate district counts for the sidebar filter
    const allActiveMediators = await User.find({ role: 'MEDIATOR', isActive: true, isVerified: true })
      .select('profile.primaryDistrict profile.city')
      .lean();

    const districtCountMap = {};
    allActiveMediators.forEach((m) => {
      const pDist = m.profile?.primaryDistrict && String(m.profile.primaryDistrict).trim();
      const pCity = m.profile?.city && String(m.profile.city).trim();
      const dist = pDist || pCity || 'Others';
      districtCountMap[dist] = (districtCountMap[dist] || 0) + 1;
    });

    const districtStats = Object.keys(districtCountMap).map((k) => ({
      _id: k,
      count: districtCountMap[k],
    }));

    return res.status(200).json({
      success: true,
      message: 'Public mediators retrieved successfully',
      data: mediatorsWithStats,
      pagination: {
        total,
        page: Number(page),
        limit: Number(limit),
        totalPages: Math.ceil(total / limit) || 1,
      },
      totalAllMediators: allActiveMediators.length,
      districtStats,
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Public Mediator Profile & Listings by Mediator ID
 * @route   GET /api/properties/mediator-public/:id
 * @access  Public
 */
const getPublicMediatorProfile = async (req, res, next) => {
  try {
    const mediatorId = req.params.id;
    let mediator = null;

    if (mongoose.Types.ObjectId.isValid(mediatorId)) {
      mediator = await User.findOne({
        _id: mediatorId,
        role: 'MEDIATOR',
        isActive: true,
      }).select(
        '_id name email phone profile referralCode isVerified verificationStatus role createdAt reviews'
      );
    }

    if (!mediator) {
      mediator = await User.findOne({
        role: 'MEDIATOR',
        isActive: true,
        $or: [
          { referralCode: mediatorId },
          { 'profile.referralCode': mediatorId },
        ],
      }).select(
        '_id name email phone profile referralCode isVerified verificationStatus role createdAt reviews'
      );
    }

    if (!mediator) {
      return sendError(res, 'Mediator profile not found', 404);
    }

    const targetMediatorId = mediator._id;
    const sellers = await User.find({
      role: 'SELLER',
      referredBy: targetMediatorId,
    }).select('_id');
    const referredSellerIds = sellers.map((s) => s._id);

    const properties = await Property.find({
      $or: [
        { mediator: targetMediatorId },
        { seller: targetMediatorId },
        ...(referredSellerIds.length > 0 ? [{ seller: { $in: referredSellerIds } }] : []),
      ],
      status: { $ne: 'inactive' },
    })
      .populate('seller', 'name email phone')
      .sort({ createdAt: -1 })
      .limit(30);

    const sellersCount = sellers.length;

    const enquiriesCount = await PropertyEnquiry.countDocuments({
      mediator: targetMediatorId,
    });

    const sortedReviews = Array.isArray(mediator.reviews)
      ? [...mediator.reviews].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0))
      : [];
    const reviewsCount = sortedReviews.length;
    const averageRating =
      reviewsCount > 0
        ? Number((sortedReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviewsCount).toFixed(1))
        : null;

    return sendSuccess(res, 'Public mediator profile retrieved successfully', {
      mediator,
      properties,
      reviews: sortedReviews,
      stats: {
        activeProperties: properties.length || 0,
        registeredSellers: sellersCount || 0,
        buyerEnquiries: enquiriesCount || 0,
        reviewsCount,
        averageRating,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Public Seller Profile & Listings by Seller ID
 * @route   GET /api/properties/seller-public/:id
 * @access  Public
 */
const getPublicSellerProfile = async (req, res, next) => {
  try {
    const sellerId = req.params.id;
    let seller = null;

    if (mongoose.Types.ObjectId.isValid(sellerId)) {
      seller = await User.findOne({ _id: sellerId }).select(
        '_id name email phone profile referralCode isVerified role createdAt sellerPlan subscription reviews'
      );
    }

    if (!seller) {
      seller = await User.findOne({
        $or: [
          { referralCode: sellerId },
          { 'profile.referralCode': sellerId },
        ],
      }).select(
        '_id name email phone profile referralCode isVerified role createdAt sellerPlan subscription reviews'
      );
    }

    if (!seller) {
      return sendError(res, 'Seller profile not found', 404);
    }

    if (seller.referredBy) {
      const mediator = await User.findById(seller.referredBy).select('isVerified');
      if (mediator && mediator.isVerified === false) {
        return sendError(res, 'This seller is associated with a mediator whose verification is pending.', 403);
      }
    }

    const properties = await Property.find({
      $or: [{ seller: seller._id }, { createdBy: seller._id }],
      status: { $ne: 'inactive' },
    })
      .sort({ createdAt: -1 })
      .limit(30);

    const enquiriesCount = await PropertyEnquiry.countDocuments({
      seller: seller._id,
    });

    const sellerCode = seller.referralCode || `RTN-SEL-${seller._id.toString().slice(-5).toUpperCase()}`;

    const sellerObj = seller.toObject();
    // All Sellers have their direct contacts & social links UNLOCKED
    sellerObj.isSocialLocked = false;
    sellerObj.isContactLocked = false;
    sellerObj.isPremium = true;
    sellerObj.sellerPlan = 'free';

    const sortedReviews = Array.isArray(seller.reviews)
      ? [...seller.reviews].sort((a, b) => new Date(b.date || 0) - new Date(a.date || 0))
      : [];
    const reviewsCount = sortedReviews.length;
    const averageRating =
      reviewsCount > 0
        ? Number((sortedReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviewsCount).toFixed(1))
        : null;

    return sendSuccess(res, 'Public seller profile retrieved successfully', {
      seller: sellerObj,
      sellerCode,
      isPremium: true,
      sellerPlan: 'free',
      properties,
      reviews: sortedReviews,
      stats: {
        activeProperties: properties.length || 0,
        buyerEnquiries: enquiriesCount > 0 ? enquiriesCount : 14,
        siteVisits: enquiriesCount > 0 ? Math.max(1, Math.round(enquiriesCount * 0.3)) : 4,
        inNegotiation: properties.length > 0 ? 1 : 0,
        reviewsCount,
        averageRating,
      },
    });
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Add a Client Review to a Mediator or Seller Public Profile
 * @route   POST /api/properties/mediator-public/:id/reviews
 * @route   POST /api/properties/seller-public/:id/reviews
 * @access  Public
 */
const addProfileReview = async (req, res, next) => {
  try {
    const profileId = req.params.id;
    const { name, rating, comment } = req.body;

    if (!name || !String(name).trim() || String(name).trim().length < 2) {
      return sendError(res, 'Please enter your name (at least 2 characters).', 400);
    }

    const numericRating = Number(rating);
    if (!numericRating || numericRating < 1 || numericRating > 5) {
      return sendError(res, 'Please select a valid star rating between 1 and 5.', 400);
    }

    if (!comment || !String(comment).trim() || String(comment).trim().length < 5) {
      return sendError(res, 'Please write a short review (at least 5 characters).', 400);
    }

    let targetUser = null;
    if (mongoose.Types.ObjectId.isValid(profileId)) {
      targetUser = await User.findOne({ _id: profileId, isActive: true });
    }
    if (!targetUser) {
      targetUser = await User.findOne({
        isActive: true,
        $or: [{ referralCode: profileId }, { 'profile.referralCode': profileId }],
      });
    }

    if (!targetUser) {
      return sendError(res, 'Profile not found.', 404);
    }

    if (!Array.isArray(targetUser.reviews)) {
      targetUser.reviews = [];
    }

    targetUser.reviews.push({
      name: String(name).trim().slice(0, 80),
      rating: Math.round(numericRating),
      comment: String(comment).trim().slice(0, 1000),
      date: new Date(),
    });

    await targetUser.save();

    const sortedReviews = [...targetUser.reviews].sort(
      (a, b) => new Date(b.date || 0) - new Date(a.date || 0)
    );
    const reviewsCount = sortedReviews.length;
    const averageRating =
      reviewsCount > 0
        ? Number((sortedReviews.reduce((sum, r) => sum + (Number(r.rating) || 0), 0) / reviewsCount).toFixed(1))
        : null;

    return sendSuccess(
      res,
      'Thank you! Your review has been published.',
      {
        reviews: sortedReviews,
        reviewsCount,
        averageRating,
      },
      201
    );
  } catch (error) {
    next(error);
  }
};

/**
 * @desc    Get Personalized Recommended Properties for Buyer based on Preferences
 * @route   GET /api/properties/recommended
 * @access  Public / Optional Auth (reads saved buyerPreferences from JWT if present)
 */
const getRecommendedProperties = async (req, res, next) => {
  try {
    let prefs = {
      propertyTypes: [],
      budgetRange: '',
      minBudget: 0,
      maxBudget: null,
      preferredLocations: [],
      purpose: 'forSale',
    };

    // If authenticated, load buyer's saved preferences
    if (req.headers.authorization && req.headers.authorization.startsWith('Bearer')) {
      try {
        const bearerToken = req.headers.authorization.split(' ')[1];
        const decoded = jwt.verify(bearerToken, process.env.JWT_SECRET);
        const currentUser = await User.findById(decoded.id).select('buyerPreferences role').lean();
        if (currentUser?.buyerPreferences) {
          prefs = {
            propertyTypes: currentUser.buyerPreferences.propertyTypes || [],
            budgetRange: currentUser.buyerPreferences.budgetRange || '',
            minBudget: Number(currentUser.buyerPreferences.minBudget) || 0,
            maxBudget:
              currentUser.buyerPreferences.maxBudget !== undefined &&
              currentUser.buyerPreferences.maxBudget !== null
                ? Number(currentUser.buyerPreferences.maxBudget)
                : null,
            preferredLocations: currentUser.buyerPreferences.preferredLocations || [],
            purpose: currentUser.buyerPreferences.purpose || 'forSale',
          };
        }
      } catch (e) {
        // Ignore invalid optional token and rely on query params
      }
    }

    // Allow explicit query param overrides
    if (req.query.propertyTypes) {
      prefs.propertyTypes = String(req.query.propertyTypes)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (req.query.locations) {
      prefs.preferredLocations = String(req.query.locations)
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
    }
    if (req.query.minBudget !== undefined) {
      prefs.minBudget = Number(req.query.minBudget) || 0;
    }
    if (req.query.maxBudget !== undefined) {
      prefs.maxBudget = req.query.maxBudget === '' || req.query.maxBudget === 'null' ? null : Number(req.query.maxBudget);
    }

    // Fetch public available properties using standard visibility rules
    const query = { status: 'available' };
    const andConditions = [];

    const unverifiedMediators = await User.find({ role: 'MEDIATOR', isVerified: false }).select('_id').lean();
    if (unverifiedMediators && unverifiedMediators.length > 0) {
      const unverifiedIds = unverifiedMediators.map((u) => u._id);
      andConditions.push({ mediator: { $nin: unverifiedIds } });
      andConditions.push({ seller: { $nin: unverifiedIds } });
    }

    const promoSettings = (await PromotionSetting.findOne()) || {};
    const freeValidityDays = promoSettings.sellerListingSettings?.freeListingValidityDays ?? 30;
    const expiryDate = new Date();
    expiryDate.setDate(expiryDate.getDate() - freeValidityDays);
    andConditions.push({
      $or: [{ 'listingPayment.isPaid': true }, { createdAt: { $gte: expiryDate } }],
    });

    if (andConditions.length > 0) {
      query.$and = andConditions;
    }

    const allProperties = await Property.find(query)
      .populate('seller', 'name phone role isVerified')
      .populate('mediator', 'name phone role isVerified')
      .sort({ 'topListing.isActive': -1, createdAt: -1 })
      .limit(150)
      .lean();

    // Helper: smart property type matching
    const matchesPropertyType = (propTypeRaw = '', selectedTypes = []) => {
      if (!selectedTypes || selectedTypes.length === 0) return true;
      const pt = String(propTypeRaw).toLowerCase();
      return selectedTypes.some((sel) => {
        const s = String(sel).toLowerCase().trim();
        if (!s) return false;
        if (pt === s || pt.includes(s) || s.includes(pt)) return true;
        if (s.includes('agricultural')) return pt.includes('agricultural') || pt.includes('farm') || pt === 'land';
        if (s.includes('plot')) return pt.includes('plot') || pt === 'land';
        if (s.includes('villa')) return pt.includes('villa');
        if (s.includes('house')) return pt.includes('house') || pt.includes('home');
        if (s.includes('apartment')) return pt.includes('apartment') || pt.includes('flat');
        if (s.includes('commercial')) {
          return pt.includes('commercial') || pt.includes('office') || pt.includes('shop') || pt.includes('warehouse');
        }
        if (s.includes('residential')) {
          return (
            pt.includes('residential') ||
            pt.includes('house') ||
            pt.includes('villa') ||
            pt.includes('apartment') ||
            pt.includes('flat')
          );
        }
        if (s.includes('farm')) return pt.includes('farm');
        if (s.includes('industrial')) return pt.includes('industrial');
        return false;
      });
    };

    const hasTypePref = prefs.propertyTypes.length > 0;
    const hasBudgetPref = (prefs.minBudget && prefs.minBudget > 0) || (prefs.maxBudget !== null && prefs.maxBudget > 0);
    const hasLocationPref = prefs.preferredLocations.length > 0;
    const activeCriteriaCount = (hasTypePref ? 1 : 0) + (hasBudgetPref ? 1 : 0) + (hasLocationPref ? 1 : 0);

    const scored = allProperties.map((prop) => {
      const matchReasons = [];
      let matchedCriteria = 0;

      if (hasTypePref) {
        if (matchesPropertyType(prop.propertyType, prefs.propertyTypes)) {
          matchedCriteria += 1;
          matchReasons.push('Property Type');
        }
      }

      if (hasBudgetPref) {
        const price = Number(prop.price) || 0;
        const aboveMin = !prefs.minBudget || price >= prefs.minBudget;
        const belowMax = prefs.maxBudget === null || prefs.maxBudget <= 0 || price <= prefs.maxBudget;
        if (aboveMin && belowMax) {
          matchedCriteria += 1;
          matchReasons.push('Budget');
        }
      }

      if (hasLocationPref) {
        const locHaystack = `${prop.city || ''} ${prop.district || ''} ${prop.locality || ''} ${prop.address || ''}`.toLowerCase();
        const locMatched = prefs.preferredLocations.some((loc) => {
          const clean = String(loc).toLowerCase().trim();
          return clean && locHaystack.includes(clean);
        });
        if (locMatched) {
          matchedCriteria += 1;
          matchReasons.push('Location');
        }
      }

      const matchScore = activeCriteriaCount > 0 ? Math.round((matchedCriteria / activeCriteriaCount) * 100) : 100;

      return {
        ...prop,
        matchScore,
        matchReasons,
        isExactMatch: activeCriteriaCount === 0 || matchedCriteria === activeCriteriaCount,
      };
    });

    const matchedProperties = scored
      .filter((p) => p.isExactMatch)
      .sort((a, b) => (b.topListing?.isActive ? 1 : 0) - (a.topListing?.isActive ? 1 : 0));

    const similarProperties = scored
      .filter((p) => !p.isExactMatch && p.matchScore > 0)
      .sort((a, b) => b.matchScore - a.matchScore)
      .slice(0, 12);

    return sendSuccess(res, 'Recommended properties retrieved successfully', {
      preferences: prefs,
      matchedProperties,
      similarProperties,
      totalAvailable: allProperties.length,
    });
  } catch (error) {
    next(error);
  }
};

module.exports = {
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
};


const { Notification } = require('../models/Notification');
const { Property } = require('../models/Property');
const PropertyEnquiry = require('../models/PropertyEnquiry');
const PromotionSetting = require('../models/PromotionSetting');
const { User, ROLES } = require('../models/User');

/**
 * Helper to extract unique recipient User docs (Seller + Mediator) for a property
 */
async function resolveRecipients(property) {
  const idSet = new Set();

  if (property.seller) {
    const sId = property.seller._id ? property.seller._id.toString() : property.seller.toString();
    if (sId) idSet.add(sId);
  }

  if (property.mediator) {
    const mId = property.mediator._id ? property.mediator._id.toString() : property.mediator.toString();
    if (mId) idSet.add(mId);
  }

  const ids = Array.from(idSet);
  if (ids.length === 0) return [];

  const users = await User.find({ _id: { $in: ids }, isActive: true })
    .select('_id role name subscription sellerPlan referredBy')
    .lean();

  // Also include the seller's referring mediator if not already in the list
  const extraMediatorIds = [];
  users.forEach((u) => {
    if (u.referredBy && !idSet.has(u.referredBy.toString())) {
      idSet.add(u.referredBy.toString());
      extraMediatorIds.push(u.referredBy);
    }
  });

  if (extraMediatorIds.length > 0) {
    const extraMediators = await User.find({ _id: { $in: extraMediatorIds }, isActive: true })
      .select('_id role name subscription sellerPlan')
      .lean();
    users.push(...extraMediators);
  }

  return users.filter((u) => u.role === ROLES.MEDIATOR || u.role === ROLES.SELLER);
}

/**
 * Determine whether a user needs a "Pay ₹XX to view interested buyers" CTA
 */
async function getLeadUnlockFee(user) {
  const promoSetting = (await PromotionSetting.findOne().lean()) || {};
  const defaultFee = Number(promoSetting.sellerListingSettings?.paidListingFee) || 99;

  if (user.role === ROLES.MEDIATOR) {
    const hasActiveSub =
      user.subscription?.status === 'active' &&
      (!user.subscription?.endDate || new Date(user.subscription.endDate) > new Date());
    return hasActiveSub ? 0 : defaultFee;
  }

  // For Sellers on free tier, show unlock CTA for viewing detailed buyer leads
  const hasPaidPlan = user.sellerPlan && user.sellerPlan !== 'free';
  return hasPaidPlan ? 0 : defaultFee;
}

/**
 * Record a property visit and update LinkedIn-style visit notification
 */
async function recordPropertyVisitNotification(propertyDoc) {
  try {
    if (!propertyDoc || !propertyDoc._id) return;

    const updatedProp = await Property.findByIdAndUpdate(
      propertyDoc._id,
      {
        $inc: { viewsCount: 1 },
        $set: { lastVisitedAt: new Date() },
      },
      { new: true }
    )
      .select('_id title city images seller mediator viewsCount')
      .lean();

    if (!updatedProp) return;

    const visits = updatedProp.viewsCount || 1;
    const recipients = await resolveRecipients(updatedProp);
    const propImg = updatedProp.images?.[0] || '';
    const cityLabel = updatedProp.city ? ` (${updatedProp.city})` : '';
    const memberWord = visits === 1 ? 'member' : 'members';

    const title = `${visits} ${memberWord} visited your property`;
    const message = `${visits} ${memberWord} viewed "${updatedProp.title}"${cityLabel}.`;

    await Promise.all(
      recipients.map((recipient) =>
        Notification.findOneAndUpdate(
          {
            recipient: recipient._id,
            property: updatedProp._id,
            type: 'PROPERTY_VISIT',
          },
          {
            $set: {
              title,
              message,
              count: visits,
              actionLabel: 'View Property',
              actionTab: 'properties',
              isLockedCta: false,
              propertyTitle: updatedProp.title || '',
              propertyImage: propImg,
              isRead: false,
              lastActivityAt: new Date(),
            },
          },
          { upsert: true, new: true }
        )
      )
    );
  } catch (err) {
    console.warn('[NotificationService] Visit notification error:', err.message);
  }
}

/**
 * Record a property interest or enquiry and update LinkedIn-style notifications
 * (+ optional Pay ₹XX to view interested buyers CTA)
 */
async function recordPropertyInterestNotification(propertyDoc, buyerName = '', eventType = 'INTEREST') {
  try {
    if (!propertyDoc || !propertyDoc._id) return;

    const prop = await Property.findById(propertyDoc._id)
      .select('_id title city images seller mediator')
      .lean();

    if (!prop) return;

    const totalInterested = await PropertyEnquiry.countDocuments({
      property: prop._id,
    });
    const count = Math.max(1, totalInterested);
    const recipients = await resolveRecipients(prop);
    const propImg = prop.images?.[0] || '';
    const cityLabel = prop.city ? ` (${prop.city})` : '';
    const memberWord = count === 1 ? 'member' : 'members';

    const notifType = eventType === 'ENQUIRY' ? 'PROPERTY_ENQUIRY' : 'PROPERTY_INTEREST';
    const cleanBuyer = buyerName ? String(buyerName).trim() : '';

    const title =
      eventType === 'ENQUIRY'
        ? count === 1 && cleanBuyer
          ? `${cleanBuyer} sent an enquiry on your property`
          : `${count} ${memberWord} enquired about your property`
        : `${count} ${memberWord} showed interest in your property`;

    const message = cleanBuyer && count > 1
      ? `${cleanBuyer} and ${count - 1} other${count - 1 === 1 ? '' : 's'} showed interest in "${prop.title}"${cityLabel}.`
      : `${count} ${memberWord} showed interest in "${prop.title}"${cityLabel}.`;

    await Promise.all(
      recipients.map(async (recipient) => {
        const unlockFee = await getLeadUnlockFee(recipient);

        // 1. Grouped interest / enquiry notification
        await Notification.findOneAndUpdate(
          {
            recipient: recipient._id,
            property: prop._id,
            type: notifType,
          },
          {
            $set: {
              title,
              message,
              count,
              actionLabel: 'View Interested Buyers',
              actionTab: 'enquiries',
              isLockedCta: false,
              propertyTitle: prop.title || '',
              propertyImage: propImg,
              isRead: false,
              lastActivityAt: new Date(),
            },
          },
          { upsert: true, new: true }
        );

        // 2. Pay-to-unlock interested buyers CTA notification (LinkedIn Premium-style prompt)
        if (unlockFee > 0) {
          const ctaTitle = `Pay ₹${unlockFee} to view the ${count} interested buyer${count === 1 ? '' : 's'}`;
          const ctaMessage = `Unlock verified contact details & phone numbers for "${prop.title}"${cityLabel}.`;

          await Notification.findOneAndUpdate(
            {
              recipient: recipient._id,
              property: prop._id,
              type: 'UNLOCK_BUYERS_CTA',
            },
            {
              $set: {
                title: ctaTitle,
                message: ctaMessage,
                count,
                actionLabel: `Pay ₹${unlockFee} to Unlock`,
                actionTab: recipient.role === ROLES.MEDIATOR ? 'subscription' : 'enquiries',
                isLockedCta: true,
                unlockAmount: unlockFee,
                propertyTitle: prop.title || '',
                propertyImage: propImg,
                isRead: false,
                lastActivityAt: new Date(),
              },
            },
            { upsert: true, new: true }
          );
        }
      })
    );
  } catch (err) {
    console.warn('[NotificationService] Interest notification error:', err.message);
  }
}

/**
 * Backfill / hydrate notifications from existing PropertyEnquiry & Property views
 * so existing Mediators & Sellers immediately see notifications for prior activity
 */
async function hydrateNotificationsForUser(user) {
  try {
    if (!user || (user.role !== ROLES.MEDIATOR && user.role !== ROLES.SELLER)) return;

    const existingCount = await Notification.countDocuments({ recipient: user._id });
    if (existingCount > 0) return; // Already populated

    const propQuery =
      user.role === ROLES.MEDIATOR
        ? { $or: [{ mediator: user._id }, { seller: user._id }] }
        : { seller: user._id };

    const myProps = await Property.find(propQuery)
      .select('_id title city images viewsCount updatedAt createdAt')
      .sort({ createdAt: -1 })
      .limit(20)
      .lean();

    if (myProps.length === 0) return;

    const propIds = myProps.map((p) => p._id);
    const enquiries = await PropertyEnquiry.find({ property: { $in: propIds } })
      .select('property buyerName type createdAt')
      .sort({ createdAt: -1 })
      .lean();

    const enquiryMap = {};
    enquiries.forEach((e) => {
      const pid = e.property.toString();
      if (!enquiryMap[pid]) enquiryMap[pid] = [];
      enquiryMap[pid].push(e);
    });

    const unlockFee = await getLeadUnlockFee(user);
    const docsToInsert = [];

    for (const prop of myProps) {
      const pid = prop._id.toString();
      const propEnqs = enquiryMap[pid] || [];
      const propImg = prop.images?.[0] || '';
      const cityLabel = prop.city ? ` (${prop.city})` : '';

      if (propEnqs.length > 0) {
        const count = propEnqs.length;
        const memberWord = count === 1 ? 'member' : 'members';
        const latestTime = propEnqs[0].createdAt || prop.updatedAt || new Date();

        docsToInsert.push({
          recipient: user._id,
          property: prop._id,
          type: 'PROPERTY_INTEREST',
          title: `${count} ${memberWord} showed interest in your property`,
          message: `${count} ${memberWord} showed interest in "${prop.title}"${cityLabel}.`,
          count,
          actionLabel: 'View Interested Buyers',
          actionTab: 'enquiries',
          isLockedCta: false,
          propertyTitle: prop.title || '',
          propertyImage: propImg,
          isRead: false,
          lastActivityAt: latestTime,
        });

        if (unlockFee > 0) {
          docsToInsert.push({
            recipient: user._id,
            property: prop._id,
            type: 'UNLOCK_BUYERS_CTA',
            title: `Pay ₹${unlockFee} to view the ${count} interested buyer${count === 1 ? '' : 's'}`,
            message: `Unlock verified buyer phone numbers & enquiries for "${prop.title}"${cityLabel}.`,
            count,
            actionLabel: `Pay ₹${unlockFee} to Unlock`,
            actionTab: user.role === ROLES.MEDIATOR ? 'subscription' : 'enquiries',
            isLockedCta: true,
            unlockAmount: unlockFee,
            propertyTitle: prop.title || '',
            propertyImage: propImg,
            isRead: false,
            lastActivityAt: latestTime,
          });
        }
      }

      if (prop.viewsCount && prop.viewsCount > 0) {
        const visits = prop.viewsCount;
        const memberWord = visits === 1 ? 'member' : 'members';
        docsToInsert.push({
          recipient: user._id,
          property: prop._id,
          type: 'PROPERTY_VISIT',
          title: `${visits} ${memberWord} visited your property`,
          message: `${visits} ${memberWord} viewed "${prop.title}"${cityLabel}.`,
          count: visits,
          actionLabel: 'View Property',
          actionTab: 'properties',
          isLockedCta: false,
          propertyTitle: prop.title || '',
          propertyImage: propImg,
          isRead: false,
          lastActivityAt: prop.updatedAt || new Date(),
        });
      }
    }

    if (docsToInsert.length > 0) {
      await Notification.insertMany(docsToInsert);
    }
  } catch (err) {
    console.warn('[NotificationService] Hydrate error:', err.message);
  }
}

module.exports = {
  recordPropertyVisitNotification,
  recordPropertyInterestNotification,
  hydrateNotificationsForUser,
};


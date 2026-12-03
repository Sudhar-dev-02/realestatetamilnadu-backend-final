const express = require('express');
const mongoose = require('mongoose');
const { Property } = require('../models/Property');

const router = express.Router();

const escapeHtml = (value = '') =>
  String(value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

/**
 * Helper to resolve absolute public URL for images
 */
const resolveAbsoluteImageUrl = (imagePath, baseUrl) => {
  if (!imagePath) {
    return `${baseUrl}/images/logo/logo-dark.png`;
  }
  const clean = String(imagePath).trim().replace(/\\/g, '/');
  if (clean.startsWith('http://') || clean.startsWith('https://')) {
    return clean;
  }
  // Route uploads through /api/uploads so Nginx /api proxy serves it cleanly
  const uploadMatch = clean.match(/^\/?(?:api\/)?uploads\/(.+)$/);
  if (uploadMatch) {
    return `${baseUrl}/api/uploads/${uploadMatch[1]}`;
  }
  const cleanPath = clean.startsWith('/') ? clean : `/${clean}`;
  return `${baseUrl}${cleanPath}`;
};

/**
 * Handle Property Share Route for WhatsApp, Facebook, Twitter, Googlebot, and Social Crawlers
 * Supports lookup by MongoDB _id OR human-readable propertyId (e.g., RETN-PROP-343354)
 * Generates complete server-side rendered semantic HTML + OpenGraph + JSON-LD Schema.
 */
const handlePropertyShare = async (req, res) => {
  try {
    const rawId = (req.params.id || '').trim();
    if (!rawId) {
      return res.status(400).send('Invalid property identifier');
    }

    const queryConditions = [{ propertyId: rawId }];
    if (mongoose.Types.ObjectId.isValid(rawId)) {
      queryConditions.push({ _id: rawId });
    }

    const property = await Property.findOne({
      $or: queryConditions,
    }).lean();

    const host = req.get('host');
    const forwardedProto = req.get('x-forwarded-proto');
    const isHttps = req.secure || forwardedProto === 'https' || process.env.NODE_ENV === 'production';
    const protocol = isHttps ? 'https' : req.protocol;
    
    // Canonical primary domain: prefer www.realestatetamilnadu.com
    const forwardedHost = req.get('x-forwarded-host');
    const effectiveHost = forwardedHost || host;
    const baseUrl = (process.env.PUBLIC_URL || `${protocol}://${effectiveHost}`).replace(/\/+$/, '');
    const clientBaseUrl = (process.env.CLIENT_URL || baseUrl).replace(/\/+$/, '');

    if (!property) {
      res.status(404).set('Content-Type', 'text/html; charset=utf-8');
      return res.send(`
        <!DOCTYPE html>
        <html lang="en">
          <head>
            <meta charset="UTF-8" />
            <meta name="viewport" content="width=device-width, initial-scale=1.0" />
            <title>Property Not Found | Real Estate Tamil Nadu</title>
            <meta name="robots" content="noindex, follow" />
            <style>
              body { font-family: system-ui, -apple-system, sans-serif; display: flex; align-items: center; justify-content: center; min-height: 100vh; margin: 0; background: #f8fafc; color: #1e293b; text-align: center; padding: 20px; }
              .card { background: white; padding: 40px; border-radius: 16px; box-shadow: 0 4px 20px rgba(0,0,0,0.08); max-width: 480px; width: 100%; }
              h1 { font-size: 24px; margin-bottom: 12px; color: #0f172a; }
              p { font-size: 15px; color: #64748b; margin-bottom: 24px; line-height: 1.5; }
              a { display: inline-block; background: #1563df; color: white; padding: 12px 24px; border-radius: 8px; text-decoration: none; font-weight: 600; }
            </style>
          </head>
          <body>
            <div class="card">
              <h1>Listing Not Found</h1>
              <p>The property listing you are looking for has either expired or been removed.</p>
              <a href="${clientBaseUrl}/properties">Browse Available Properties in Tamil Nadu</a>
            </div>
          </body>
        </html>
      `);
    }

    const priceNum = property.price ? Number(property.price) : 0;
    const priceFormatted = property.priceFormatted || (priceNum ? `₹${priceNum.toLocaleString('en-IN')}` : 'Price on Request');
    
    const cityOrDistrict = property.city || property.district || 'Tamil Nadu';
    const title = `${property.title || 'Property for Sale'} | ${priceFormatted} in ${cityOrDistrict} | Real Estate Tamil Nadu`;

    // Dynamic specs
    const specsParts = [];
    if (property.beds) specsParts.push(`${property.beds} BHK`);
    if (property.sqft) specsParts.push(`${Number(property.sqft).toLocaleString('en-IN')} Sq.ft`);
    if (property.propertyType) specsParts.push(property.propertyType);
    if (property.city || property.address) specsParts.push(property.city || property.address);

    const description = property.description && property.description.length > 30
      ? property.description.slice(0, 160) + '...'
      : `Verified ${property.propertyType || 'property'} for sale in ${cityOrDistrict}, Tamil Nadu. Area: ${property.sqft || ''} Sq.ft, Price: ${priceFormatted}. Direct verified seller contact.`;

    // Primary image selection
    const primaryImageRaw = (property.images && property.images.length > 0)
      ? property.images[0]
      : '/images/banner/banner-property-5.jpg';

    const imageUrl = resolveAbsoluteImageUrl(primaryImageRaw, baseUrl);

    // Canonical link
    const identifier = property.propertyId || property._id;
    const canonicalShareUrl = `${baseUrl}/property/${encodeURIComponent(identifier)}`;
    const districtHubUrl = `${baseUrl}/properties?location=${encodeURIComponent(cityOrDistrict)}`;

    // Client redirect target URL (directs to the React HashRouter SPA view)
    const clientRedirectUrl = `${clientBaseUrl}/#/property-details?id=${encodeURIComponent(property._id)}`;

    // Google JSON-LD Structured Data Schema
    const jsonLdSchema = [
      {
        '@context': 'https://schema.org',
        '@type': 'RealEstateListing',
        '@id': `${canonicalShareUrl}#listing`,
        name: property.title,
        description: property.description || description,
        url: canonicalShareUrl,
        datePosted: property.createdAt || new Date().toISOString(),
        image: imageUrl,
        offers: {
          '@type': 'Offer',
          price: priceNum,
          priceCurrency: 'INR',
          priceSpecification: {
            '@type': 'UnitPriceSpecification',
            price: priceNum,
            priceCurrency: 'INR',
            valueAddedTaxIncluded: true,
          },
          availability: property.status === 'sold' ? 'https://schema.org/SoldOut' : 'https://schema.org/InStock',
          url: canonicalShareUrl,
        },
      },
      {
        '@context': 'https://schema.org',
        '@type': 'SingleFamilyResidence',
        name: property.title,
        description: property.description || description,
        address: {
          '@type': 'PostalAddress',
          streetAddress: property.address || property.locality || cityOrDistrict,
          addressLocality: property.city || property.district || cityOrDistrict,
          addressRegion: 'Tamil Nadu',
          addressCountry: 'IN',
        },
        floorSize: property.sqft ? {
          '@type': 'QuantitativeValue',
          value: Number(property.sqft),
          unitCode: 'FTK',
        } : undefined,
        numberOfRooms: property.beds || undefined,
        numberOfBathroomsTotal: property.bathrooms || undefined,
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          {
            '@type': 'ListItem',
            position: 1,
            name: 'Home',
            item: `${baseUrl}/`,
          },
          {
            '@type': 'ListItem',
            position: 2,
            name: 'Properties',
            item: `${baseUrl}/properties`,
          },
          {
            '@type': 'ListItem',
            position: 3,
            name: cityOrDistrict,
            item: districtHubUrl,
          },
          {
            '@type': 'ListItem',
            position: 4,
            name: property.title,
            item: canonicalShareUrl,
          },
        ],
      },
    ];

    res.set('Content-Type', 'text/html; charset=utf-8');
    res.set('Cache-Control', 'public, max-age=1800, s-maxage=86400');

    return res.send(`
<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>${escapeHtml(title)}</title>
    <meta name="description" content="${escapeHtml(description)}" />
    <link rel="canonical" href="${escapeHtml(canonicalShareUrl)}" />
    <meta name="robots" content="index, follow, max-image-preview:large, max-snippet:-1" />

    <!-- Open Graph / Facebook / WhatsApp Preview Tags -->
    <meta property="og:type" content="website" />
    <meta property="og:site_name" content="Real Estate Tamil Nadu" />
    <meta property="og:url" content="${escapeHtml(canonicalShareUrl)}" />
    <meta property="og:title" content="${escapeHtml(title)}" />
    <meta property="og:description" content="${escapeHtml(description)}" />
    <meta property="og:image" content="${escapeHtml(imageUrl)}" />
    <meta property="og:image:secure_url" content="${escapeHtml(imageUrl)}" />
    <meta property="og:image:width" content="1200" />
    <meta property="og:image:height" content="630" />
    <meta property="og:image:alt" content="${escapeHtml(property.title || 'Property Photo')}" />

    <!-- Twitter Card Meta Tags -->
    <meta name="twitter:card" content="summary_large_image" />
    <meta name="twitter:site" content="@retn2026" />
    <meta name="twitter:url" content="${escapeHtml(canonicalShareUrl)}" />
    <meta name="twitter:title" content="${escapeHtml(title)}" />
    <meta name="twitter:description" content="${escapeHtml(description)}" />
    <meta name="twitter:image" content="${escapeHtml(imageUrl)}" />

    <!-- JSON-LD Structured Data Schema for Google Search Engine -->
    <script type="application/ld+json">
      ${JSON.stringify(jsonLdSchema)}
    </script>

    <!-- Instant Redirect for Real Humans (Crawlers ignore JavaScript) -->
    <script>
      (function() {
        try {
          window.location.replace(${JSON.stringify(clientRedirectUrl)});
        } catch(e) {
          window.location.href = ${JSON.stringify(clientRedirectUrl)};
        }
      })();
    </script>

    <style>
      body {
        margin: 0;
        padding: 0;
        background: #0f172a;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
        color: #f8fafc;
        display: flex;
        align-items: center;
        justify-content: center;
        min-height: 100vh;
        box-sizing: border-box;
      }
      .preview-container {
        max-width: 680px;
        width: 92%;
        background: #1e293b;
        border-radius: 16px;
        overflow: hidden;
        box-shadow: 0 20px 40px rgba(0,0,0,0.4);
        border: 1px solid #334155;
        margin: 20px auto;
        text-align: left;
      }
      .preview-image {
        width: 100%;
        height: 320px;
        object-fit: cover;
        display: block;
        background: #0f172a;
      }
      .preview-body {
        padding: 28px;
      }
      .breadcrumbs {
        font-size: 13px;
        color: #94a3b8;
        margin-bottom: 12px;
      }
      .breadcrumbs a {
        color: #38bdf8;
        text-decoration: none;
      }
      .property-price {
        color: #38bdf8;
        font-size: 26px;
        font-weight: 700;
        margin-bottom: 8px;
      }
      .property-title {
        font-size: 22px;
        font-weight: 700;
        color: #ffffff;
        margin: 0 0 14px 0;
        line-height: 1.35;
      }
      .specs-grid {
        display: grid;
        grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
        gap: 12px;
        margin: 18px 0;
        background: #0f172a;
        padding: 14px;
        border-radius: 10px;
      }
      .spec-item {
        font-size: 13px;
        color: #cbd5e1;
      }
      .spec-item strong {
        display: block;
        color: #ffffff;
        font-size: 14px;
      }
      .property-desc {
        font-size: 14.5px;
        color: #94a3b8;
        margin: 0 0 24px 0;
        line-height: 1.6;
      }
      .redirect-btn {
        display: inline-block;
        width: 100%;
        box-sizing: border-box;
        text-align: center;
        background: #1563df;
        color: #ffffff;
        padding: 14px 20px;
        border-radius: 10px;
        text-decoration: none;
        font-size: 16px;
        font-weight: 600;
        transition: background 0.2s ease;
      }
      .redirect-btn:hover {
        background: #0d4bb5;
      }
      .redirect-hint {
        text-align: center;
        font-size: 12px;
        color: #64748b;
        margin-top: 12px;
      }
    </style>
  </head>
  <body>
    <article class="preview-container">
      <img src="${escapeHtml(imageUrl)}" alt="${escapeHtml(property.title || 'Property')}" class="preview-image" width="680" height="320" />
      <div class="preview-body">
        <nav class="breadcrumbs" aria-label="Breadcrumb">
          <a href="${baseUrl}/">Home</a> &gt; 
          <a href="${baseUrl}/properties">Properties</a> &gt; 
          <a href="${escapeHtml(districtHubUrl)}">${escapeHtml(cityOrDistrict)}</a>
        </nav>
        <div class="property-price">${escapeHtml(priceFormatted)}</div>
        <h1 class="property-title">${escapeHtml(property.title)}</h1>
        
        <div class="specs-grid">
          <div class="spec-item">Type: <strong>${escapeHtml(property.propertyType || 'Residential')}</strong></div>
          <div class="spec-item">Area: <strong>${property.sqft ? `${Number(property.sqft).toLocaleString('en-IN')} Sq.ft` : (property.landArea ? `${property.landArea} ${property.landUnit || ''}` : 'N/A')}</strong></div>
          ${property.beds ? `<div class="spec-item">Bedrooms: <strong>${escapeHtml(property.beds)} BHK</strong></div>` : ''}
          <div class="spec-item">Location: <strong>${escapeHtml(cityOrDistrict)}</strong></div>
          ${property.facingDirection ? `<div class="spec-item">Facing: <strong>${escapeHtml(property.facingDirection)}</strong></div>` : ''}
          ${property.approvalStatus ? `<div class="spec-item">Approval: <strong>${escapeHtml(property.approvalStatus)}</strong></div>` : ''}
        </div>

        <p class="property-desc">${escapeHtml(property.description || description)}</p>
        
        <a href="${escapeHtml(clientRedirectUrl)}" class="redirect-btn">View Full Property Details, Photos &amp; Contact Owner</a>
        <div class="redirect-hint">Redirecting to Real Estate Tamil Nadu...</div>
      </div>
    </article>
  </body>
</html>
    `);
  } catch (error) {
    console.error('[Share Route Error]:', error);
    res.status(500).send('Unable to load property preview');
  }
};

// Mount routes for /property/:id, /p/:id, and /api/property/:id, /api/p/:id
router.get('/property/:id', handlePropertyShare);
router.get('/p/:id', handlePropertyShare);
router.get('/api/property/:id', handlePropertyShare);
router.get('/api/p/:id', handlePropertyShare);

module.exports = router;

const http = require('http');
const fs = require('fs');
const path = require('path');
const https = require('https');
const crypto = require('crypto');
const os = require('os');
const { spawn } = require('child_process');
const ffmpegPath = require('ffmpeg-static');
const { createClient } = require('@supabase/supabase-js');
const contactProfile = require('./contact-profile');

/* =========================================================
   SETTINGS
========================================================= */

const VERIFY_TOKEN = 'drmina2024';

const META_APP_SECRET = process.env.META_APP_SECRET;
const WA_TOKEN = process.env.WA_TOKEN;
const PHONE_NUMBER_ID = process.env.PHONE_NUMBER_ID;
const WA_API_VERSION = process.env.WA_API_VERSION || 'v25.0';

const SUPABASE_URL = process.env.SUPABASE_URL;
const SUPABASE_SECRET_KEY = process.env.SUPABASE_SECRET_KEY;

const INBOX_USERNAME = process.env.INBOX_USERNAME;
const INBOX_PASSWORD = process.env.INBOX_PASSWORD;
const SESSION_SECRET =
  process.env.SESSION_SECRET ||
  INBOX_PASSWORD ||
  'change-this-in-render';

const GOOGLE_REVIEW_LINK =
  'https://g.page/r/CUs38k2cmQ1UEBM/review';

const DR_MINA_PERSONAL = '971551008368';

const SHEET_WEBHOOK =
  'https://script.google.com/macros/s/AKfycbymMR_sc62FrCdyXkD5j7q9tNCKqH-ot7ElKR0RWFTUwcWMU7032-WxHEygEaLAYIs/exec';

const COMPLAINTS_FILE = path.join(__dirname, 'complaints.json');
const INBOX_FILE = path.join(__dirname, 'inbox.html');

const supabase =
  SUPABASE_URL && SUPABASE_SECRET_KEY
    ? createClient(SUPABASE_URL, SUPABASE_SECRET_KEY)
    : null;

/* =========================================================
   PATIENT MESSAGES
========================================================= */

const MSG_NEGATIVE =
  `Thank you for your honest feedback. \u{1F64F}\n\n` +
  `I am truly sorry that your experience did not meet your expectations. ` +
  `This is not the standard of care I strive to provide.\n\n` +
  `\u{1F449} *What specifically made you feel this way, and how can I improve?*\n\n` +
  `I take every piece of feedback very seriously and personally. ` +
  `I value your trust and truly hope to have the chance to make it right. \u{1F499}\n\n` +
  `If you wish, you can also share an honest public review: ${GOOGLE_REVIEW_LINK}\n\n` +
  `\u2014 Dr. Mina`;

const MSG_POSITIVE =
  `Wonderful! Thank you so much! \u{1F31F}\n\n` +
  `I am so happy to hear that you had a great experience! \u{1F60A} ` +
  `It truly means the world to me.\n\n` +
  `If you have a moment, I would really appreciate it if you could share your kind review \u2014 ` +
  `it helps other parents find the best pediatric dentist for their little ones. \u{1F9B7}\n\n` +
  `\u{1F449} ${GOOGLE_REVIEW_LINK}\n\n` +
  `It only takes 1 minute and makes a huge difference. Thank you! \u{1F64F}\n\n` +
  `\u2014 Dr. Mina`;

const MSG_FEEDBACK_THANK_YOU =
  `Thank you for sharing this with me. \u{1F64F}\n\n` +
  `I truly appreciate your honesty and will personally work on improving this. ` +
  `I hope to have the opportunity to provide you with a better experience in the future. \u{1F499}\n\n` +
  `\u2014 Dr. Mina`;

/* =========================================================
   GENERAL HELPERS
========================================================= */

function getDubaiTime() {
  return new Date().toLocaleString('en-GB', {
    timeZone: 'Asia/Dubai'
  });
}

function loadComplaints() {
  try {
    if (fs.existsSync(COMPLAINTS_FILE)) {
      const content = fs.readFileSync(COMPLAINTS_FILE, 'utf8');
      return JSON.parse(content);
    }
  } catch (error) {
    console.error('Could not load pending feedback:', error.message);
  }

  return {};
}

function saveComplaints(data) {
  try {
    fs.writeFileSync(
      COMPLAINTS_FILE,
      JSON.stringify(data, null, 2),
      'utf8'
    );
  } catch (error) {
    console.error('Could not save pending feedback:', error.message);
  }
}

function sendJson(response, statusCode, data) {
  response.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store'
  });
  response.end(JSON.stringify(data));
}

function readRequestBody(request, maxBytes = 1_000_000) {
  return new Promise((resolve, reject) => {
    let body = '';

    request.on('data', chunk => {
      body += chunk;

      if (body.length > maxBytes) {
        reject(new Error('Request body is too large.'));
        request.destroy();
      }
    });

    request.on('end', () => resolve(body));
    request.on('error', reject);
  });
}

// Preserve exact request bytes for Meta HMAC verification.
async function readWebhookBytes(request, maxBytes = 1_000_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > maxBytes) throw new Error('Webhook body too large.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function verifyMetaSignature(rawBody, signature) {
  if (!META_APP_SECRET || typeof signature !== 'string' ||
      !/^sha256=[a-f0-9]{64}$/i.test(signature)) return false;
  const expected = crypto.createHmac('sha256', META_APP_SECRET)
    .update(rawBody).digest();
  const supplied = Buffer.from(signature.slice(7), 'hex');
  return crypto.timingSafeEqual(expected, supplied);
}

function parseCookies(request) {
  const result = {};
  const rawCookie = request.headers.cookie || '';

  rawCookie.split(';').forEach(part => {
    const separator = part.indexOf('=');

    if (separator === -1) {
      return;
    }

    const key = part.slice(0, separator).trim();
    const value = part.slice(separator + 1).trim();

    if (key) {
      result[key] = decodeURIComponent(value);
    }
  });

  return result;
}

function safeEqual(valueA, valueB) {
  const bufferA = Buffer.from(String(valueA || ''));
  const bufferB = Buffer.from(String(valueB || ''));

  if (bufferA.length !== bufferB.length) {
    return false;
  }

  return crypto.timingSafeEqual(bufferA, bufferB);
}

function signSession(payload) {
  const encodedPayload = Buffer.from(
    JSON.stringify(payload),
    'utf8'
  ).toString('base64url');

  const signature = crypto
    .createHmac('sha256', SESSION_SECRET)
    .update(encodedPayload)
    .digest('base64url');

  return `${encodedPayload}.${signature}`;
}

function verifySession(token) {
  try {
    const [encodedPayload, signature] = String(token || '').split('.');

    if (!encodedPayload || !signature) {
      return null;
    }

    const expectedSignature = crypto
      .createHmac('sha256', SESSION_SECRET)
      .update(encodedPayload)
      .digest('base64url');

    if (!safeEqual(signature, expectedSignature)) {
      return null;
    }

    const payload = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8')
    );

    if (!payload.exp || Date.now() > payload.exp) {
      return null;
    }

    return payload;
  } catch (error) {
    return null;
  }
}

function isAuthenticated(request) {
  const cookies = parseCookies(request);
  const session=verifySession(cookies.drmina_session);
  return Boolean(INBOX_USERNAME && INBOX_PASSWORD && session?.username===INBOX_USERNAME);
}

function requireAuthentication(request, response, apiRoute = false) {
  if (isAuthenticated(request)) {
    return true;
  }

  if (apiRoute) {
    sendJson(response, 401, {
      success: false,
      error: 'Please log in again.'
    });
  } else {
    response.writeHead(302, {
      Location: '/login'
    });
    response.end();
  }

  return false;
}

function normalizePhone(phone) {
  return String(phone || '').replace(/\D/g, '');
}

function escapeHtml(text) {
  return String(text || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#039;');
}

let awaitingComplaint = loadComplaints();

/* =========================================================
   LOGIN PAGE
========================================================= */

function renderLoginPage(message = '') {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Dr Mina Inbox Login</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: grid;
      place-items: center;
      padding: 24px;
      font-family: Arial, Helvetica, sans-serif;
      background:
        radial-gradient(circle at top left, #dff8f1, transparent 42%),
        linear-gradient(145deg, #f4fbf9, #edf4ff);
      color: #17324d;
    }
    .card {
      width: min(430px, 100%);
      background: rgba(255, 255, 255, 0.96);
      border: 1px solid #dce9e5;
      border-radius: 24px;
      padding: 34px;
      box-shadow: 0 24px 60px rgba(22, 61, 87, 0.14);
    }
    .logo {
      width: 64px;
      height: 64px;
      border-radius: 20px;
      display: grid;
      place-items: center;
      margin-bottom: 22px;
      font-size: 30px;
      background: #e5f8f2;
    }
    h1 { margin: 0 0 8px; font-size: 28px; }
    p { margin: 0 0 26px; color: #607287; line-height: 1.5; }
    label {
      display: block;
      margin: 15px 0 7px;
      font-size: 14px;
      font-weight: 700;
    }
    input {
      width: 100%;
      padding: 14px 15px;
      border: 1px solid #cddbd7;
      border-radius: 13px;
      font-size: 16px;
      outline: none;
    }
    input:focus {
      border-color: #1f9d7a;
      box-shadow: 0 0 0 4px rgba(31, 157, 122, 0.12);
    }
    button {
      width: 100%;
      margin-top: 22px;
      padding: 14px 18px;
      border: 0;
      border-radius: 13px;
      background: #178a6a;
      color: #fff;
      font-weight: 800;
      font-size: 16px;
      cursor: pointer;
    }
    button:hover { background: #117457; }
    .error {
      padding: 11px 13px;
      border-radius: 11px;
      margin-bottom: 14px;
      color: #9d2631;
      background: #fff0f1;
      border: 1px solid #ffd3d7;
      font-size: 14px;
    }
    .footer {
      margin-top: 18px;
      font-size: 12px;
      text-align: center;
      color: #8291a1;
    }
  </style>
</head>
<body>
  <form class="card" method="POST" action="/login">
    <div class="logo">\u{1F9B7}</div>
    <h1>Dr Mina Inbox</h1>
    <p>Secure access to your WhatsApp patient conversations.</p>
    ${message ? `<div class="error">${escapeHtml(message)}</div>` : ''}
    <label for="username">Username</label>
    <input id="username" name="username" autocomplete="username" required autofocus>
    <label for="password">Password</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required>
    <button type="submit">Log in</button>
    <div class="footer">Private clinic system</div>
  </form>
</body>
</html>`;
}

/* =========================================================
   SUPABASE DATABASE
========================================================= */

async function saveMessageToSupabase({
  phone,
  direction,
  message,
  rating = null,
  status = null,
  googleReviewSent = false,
  complaint = null,
  replied = false,
  replyMessage = null,
  whatsappMessageId = null,
  isRead = direction === 'outgoing'
}) {
  if (!supabase) {
    console.error(
      'Supabase is not connected. Check SUPABASE_URL and SUPABASE_SECRET_KEY.'
    );
    return;
  }

  try {
    const cleanPhone = normalizePhone(phone);

    // Carry the saved patient name forward to every new message so it remains
    // available even when older messages eventually fall outside the inbox limit.
    let patientName = null;
    const { data: existingNames, error: nameLookupError } = await supabase
      .from('messages')
      .select('patient_name')
      .eq('phone', `+${cleanPhone}`)
      .not('patient_name', 'is', null)
      .neq('patient_name', '')
      .order('created_timestamp', { ascending: false })
      .limit(1);

    if (nameLookupError) {
      console.error('Patient name lookup error:', nameLookupError.message);
    } else {
      patientName = existingNames?.[0]?.patient_name || null;
    }

    const { error } = await supabase
      .from('messages')
      .insert({
        phone: `+${cleanPhone}`,
        patient_name: patientName,
        direction,
        message,
        rating,
        status,
        google_review_sent: googleReviewSent,
        complaint,
        replied,
        reply_message: replyMessage,
        whatsapp_message_id: whatsappMessageId,
        is_read: isRead,
        created_timestamp: new Date().toISOString()
      });

    if (error) {
      console.error('Supabase save error:', error.message);
      return;
    }

    console.log(
      `Supabase saved: ${direction} | +${cleanPhone} | ${status || 'message'}`
    );
  } catch (error) {
    console.error('Supabase connection error:', error.message);
  }
}

/* =========================================================
   SEND WHATSAPP MESSAGE
========================================================= */

async function sendMessage(to, message, contextMessageId = null) {
  if (!WA_TOKEN) {
    throw new Error(
      'WA_TOKEN is missing from Render Environment Variables.'
    );
  }

  if (!PHONE_NUMBER_ID) {
    throw new Error(
      'PHONE_NUMBER_ID is missing from Render Environment Variables.'
    );
  }

  const cleanPhone = normalizePhone(to);

  if (!cleanPhone) {
    throw new Error('The WhatsApp phone number is invalid.');
  }

  const bodyObject = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanPhone,
    type: 'text',
    text: {
      preview_url: true,
      body: message
    }
  };

  if (contextMessageId) {
    bodyObject.context = { message_id: String(contextMessageId) };
  }

  const body = JSON.stringify(bodyObject);

  const options = {
    hostname: 'graph.facebook.com',
    path: `/${WA_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WA_TOKEN}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body)
    }
  };

  return new Promise((resolve, reject) => {
    const outgoingRequest = https.request(options, apiResponse => {
      let responseData = '';

      apiResponse.on('data', chunk => {
        responseData += chunk;
      });

      apiResponse.on('end', () => {
        console.log('WhatsApp status:', apiResponse.statusCode);
        console.log('WhatsApp response:', responseData);

        if (
          apiResponse.statusCode >= 200 &&
          apiResponse.statusCode < 300
        ) {
          let whatsappMessageId = null;

          try {
            const parsed = JSON.parse(responseData);
            whatsappMessageId = parsed.messages?.[0]?.id || null;
          } catch (error) {
            console.error(
              'Could not read WhatsApp message ID:',
              error.message
            );
          }

          resolve({
            responseData,
            whatsappMessageId
          });
        } else {
          reject(
            new Error(
              `WhatsApp rejected the message: ${responseData}`
            )
          );
        }
      });
    });

    outgoingRequest.on('error', reject);
    outgoingRequest.write(body);
    outgoingRequest.end();
  });
}


/* =========================================================
   MEDIA MESSAGE METADATA + SECURE MEDIA PROXY
========================================================= */

const MEDIA_MESSAGE_PREFIX = '__DRMINA_MEDIA__:';

function encodeMediaMessage({ mediaId, mediaType, filename, mimeType, caption = '' }) {
  const payload = {
    mediaId: String(mediaId || ''),
    mediaType: String(mediaType || 'document'),
    filename: sanitizeFilename(filename || 'attachment'),
    mimeType: String(mimeType || 'application/octet-stream'),
    caption: String(caption || '').trim().slice(0, 1024)
  };

  return MEDIA_MESSAGE_PREFIX + Buffer.from(
    JSON.stringify(payload),
    'utf8'
  ).toString('base64url');
}


function getIncomingMediaPayload(message) {
  if (!message || !message.type) return null;

  const supportedTypes = new Set([
    'image',
    'document',
    'audio',
    'video',
    'sticker'
  ]);

  if (!supportedTypes.has(message.type)) return null;

  const source = message[message.type] || {};
  const mediaId = String(source.id || '').trim();
  if (!mediaId) return null;

  const mediaType =
    message.type === 'sticker'
      ? 'image'
      : message.type;

  const defaultNames = {
    image: 'WhatsApp image',
    document: 'WhatsApp document',
    audio: 'WhatsApp voice note',
    video: 'WhatsApp video',
    sticker: 'WhatsApp sticker'
  };

  const extensionByMime = {
    'image/jpeg': '.jpg',
    'image/png': '.png',
    'image/webp': '.webp',
    'application/pdf': '.pdf',
    'audio/ogg': '.ogg',
    'audio/mpeg': '.mp3',
    'audio/mp4': '.m4a',
    'video/mp4': '.mp4'
  };

  const mimeType = String(
    source.mime_type ||
    (message.type === 'sticker' ? 'image/webp' : 'application/octet-stream')
  );

  const extension = extensionByMime[mimeType] || '';
  const filename = sanitizeFilename(
    source.filename ||
    `${defaultNames[message.type] || 'WhatsApp attachment'}${extension}`
  );

  return {
    mediaId,
    mediaType,
    filename,
    mimeType,
    caption: String(source.caption || '').trim()
  };
}

function requestMetaJson(pathname) {
  return new Promise((resolve, reject) => {
    const metaRequest = https.request({
      hostname: 'graph.facebook.com',
      path: pathname,
      method: 'GET',
      headers: {
        Authorization: `Bearer ${WA_TOKEN}`,
        Accept: 'application/json'
      }
    }, metaResponse => {
      let responseData = '';
      metaResponse.on('data', chunk => { responseData += chunk; });
      metaResponse.on('end', () => {
        if (metaResponse.statusCode >= 200 && metaResponse.statusCode < 300) {
          try { resolve(JSON.parse(responseData)); }
          catch (error) { reject(new Error('Meta returned an unreadable media response.')); }
        } else {
          reject(new Error(`Meta media request failed: ${responseData}`));
        }
      });
    });
    metaRequest.on('error', reject);
    metaRequest.end();
  });
}

async function proxyWhatsAppMedia(request, response, mediaId, download = false) {
  if (!WA_TOKEN) {
    sendJson(response, 503, { success: false, error: 'WA_TOKEN is missing from Render.' });
    return;
  }

  const cleanMediaId = String(mediaId || '').trim();
  if (!/^[A-Za-z0-9._-]+$/.test(cleanMediaId)) {
    sendJson(response, 400, { success: false, error: 'Invalid media ID.' });
    return;
  }

  try {
    const mediaInfo = await requestMetaJson(`/${WA_API_VERSION}/${encodeURIComponent(cleanMediaId)}`);
    if (!mediaInfo.url) throw new Error('Meta did not return a media download URL.');

    const mediaUrl = new URL(mediaInfo.url);
    const upstreamHeaders = {
      Authorization: `Bearer ${WA_TOKEN}`
    };

    // Audio/video elements commonly request byte ranges for metadata and seeking.
    if (request.headers.range) {
      upstreamHeaders.Range = request.headers.range;
    }

    const mediaRequest = https.request({
      hostname: mediaUrl.hostname,
      path: mediaUrl.pathname + mediaUrl.search,
      method: 'GET',
      headers: upstreamHeaders
    }, mediaResponse => {
      if (
        mediaResponse.statusCode !== 200 &&
        mediaResponse.statusCode !== 206
      ) {
        let errorBody = '';
        mediaResponse.on('data', chunk => { errorBody += chunk; });
        mediaResponse.on('end', () => {
          if (!response.headersSent) {
            sendJson(response, 502, {
              success: false,
              error: `Could not download media from Meta: ${errorBody}`
            });
          }
        });
        return;
      }

      const upstreamType = String(
        mediaResponse.headers['content-type'] || ''
      ).toLowerCase();

      // Meta may serve binary media as application/octet-stream.
      // The media metadata has the original MIME type and is better for
      // browser audio/video playback in that case.
      const contentType =
        !upstreamType ||
        upstreamType === 'application/octet-stream'
          ? (mediaInfo.mime_type || 'application/octet-stream')
          : upstreamType;

      const headers = {
        'Content-Type': contentType,
        'Cache-Control': 'private, max-age=300',
        'X-Content-Type-Options': 'nosniff',
        'Accept-Ranges':
          mediaResponse.headers['accept-ranges'] || 'bytes'
      };

      if (mediaResponse.headers['content-length']) {
        headers['Content-Length'] =
          mediaResponse.headers['content-length'];
      }

      if (mediaResponse.headers['content-range']) {
        headers['Content-Range'] =
          mediaResponse.headers['content-range'];
      }

      if (download) {
        headers['Content-Disposition'] = 'attachment';
      }

      response.writeHead(mediaResponse.statusCode, headers);
      mediaResponse.pipe(response);
    });

    mediaRequest.on('error', error => {
      if (!response.headersSent) {
        sendJson(response, 502, {
          success: false,
          error: error.message
        });
      } else {
        response.destroy(error);
      }
    });

    mediaRequest.end();
  } catch (error) {
    sendJson(response, 500, {
      success: false,
      error: error.message
    });
  }
}

/* =========================================================
   UPLOAD AND SEND WHATSAPP MEDIA
========================================================= */


function isMetaCompatibleAudioMime(mimeType) {
  const mime = String(mimeType || '').toLowerCase().split(';')[0].trim();

  return new Set([
    'audio/aac',
    'audio/mp4',
    'audio/mpeg',
    'audio/amr',
    'audio/ogg'
  ]).has(mime);
}

function runFfmpeg(args) {
  return new Promise((resolve, reject) => {
    if (!ffmpegPath) {
      reject(new Error('Audio converter is not available.'));
      return;
    }

    const process = spawn(ffmpegPath, args, {
      stdio: ['ignore', 'ignore', 'pipe']
    });

    let errorText = '';

    process.stderr.on('data', chunk => {
      errorText += chunk.toString();
    });

    process.on('error', reject);

    process.on('close', code => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new Error(
            `Audio conversion failed${errorText ? `: ${errorText.slice(-600)}` : '.'}`
          )
        );
      }
    });
  });
}

async function normalizeAudioForWhatsApp(fileBuffer, mimeType, filename) {
  const cleanMime = String(mimeType || '')
    .toLowerCase()
    .split(';')[0]
    .trim();

  // OGG is only accepted by WhatsApp when encoded with Opus.
  // Browser recordings can be WebM/Opus or other formats, so recordings
  // are normalized to OGG/Opus for consistent delivery.
  const isRecordedVoiceNote =
    /^voice-note-/i.test(String(filename || ''));

  const shouldConvert =
    cleanMime.startsWith('audio/') &&
    (
      isRecordedVoiceNote ||
      !isMetaCompatibleAudioMime(cleanMime) ||
      cleanMime === 'audio/ogg'
    );

  if (!shouldConvert) {
    return {
      fileBuffer,
      mimeType: cleanMime || mimeType,
      filename
    };
  }

  const tempId = crypto.randomBytes(12).toString('hex');
  const inputPath = path.join(os.tmpdir(), `patient-connect-${tempId}.input`);
  const outputPath = path.join(os.tmpdir(), `patient-connect-${tempId}.ogg`);

  try {
    fs.writeFileSync(inputPath, fileBuffer);

    await runFfmpeg([
      '-y',
      '-i', inputPath,
      '-vn',
      '-ac', '1',
      '-ar', '48000',
      '-c:a', 'libopus',
      '-b:a', '48k',
      '-application', 'voip',
      '-avoid_negative_ts', 'make_zero',
      outputPath
    ]);

    const converted = fs.readFileSync(outputPath);

    if (!converted.length) {
      throw new Error('Converted voice note was empty.');
    }

    const baseName = sanitizeFilename(filename || 'voice-note')
      .replace(/\.[^.]+$/, '');

    return {
      fileBuffer: converted,
      mimeType: 'audio/ogg',
      filename: `${baseName}.ogg`
    };
  } finally {
    try { if (fs.existsSync(inputPath)) fs.unlinkSync(inputPath); } catch (_) {}
    try { if (fs.existsSync(outputPath)) fs.unlinkSync(outputPath); } catch (_) {}
  }
}

function getWhatsAppMediaType(mimeType) {
  const mime = String(mimeType || '').toLowerCase();
  if (mime.startsWith('image/')) return 'image';
  if (mime.startsWith('video/')) return 'video';
  if (mime.startsWith('audio/')) return 'audio';
  return 'document';
}

function getMediaSizeLimitBytes(mediaType) {
  if (mediaType === 'image') return 5 * 1024 * 1024;
  if (mediaType === 'video' || mediaType === 'audio') return 16 * 1024 * 1024;
  return 25 * 1024 * 1024;
}

function sanitizeFilename(filename) {
  return String(filename || 'attachment')
    .replace(/[\\/\r\n\0\"]/g, '_')
    .slice(0, 180) || 'attachment';
}

async function uploadMediaToWhatsApp(fileBuffer, mimeType, filename) {
  if (!WA_TOKEN || !PHONE_NUMBER_ID) {
    throw new Error('WhatsApp credentials are missing from Render.');
  }

  const boundary = `----DrMinaBoundary${crypto.randomBytes(12).toString('hex')}`;
  const safeFilename = sanitizeFilename(filename);
  const lineBreak = '\r\n';

  const firstPart = Buffer.from(
    `--${boundary}${lineBreak}` +
    `Content-Disposition: form-data; name="messaging_product"${lineBreak}${lineBreak}` +
    `whatsapp${lineBreak}` +
    `--${boundary}${lineBreak}` +
    `Content-Disposition: form-data; name="file"; filename="${safeFilename}"${lineBreak}` +
    `Content-Type: ${mimeType || 'application/octet-stream'}${lineBreak}${lineBreak}`,
    'utf8'
  );
  const lastPart = Buffer.from(`${lineBreak}--${boundary}--${lineBreak}`, 'utf8');
  const requestBody = Buffer.concat([firstPart, fileBuffer, lastPart]);

  const options = {
    hostname: 'graph.facebook.com',
    path: `/${WA_API_VERSION}/${PHONE_NUMBER_ID}/media`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WA_TOKEN}`,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
      'Content-Length': requestBody.length
    }
  };

  return new Promise((resolve, reject) => {
    const mediaRequest = https.request(options, apiResponse => {
      let responseData = '';
      apiResponse.on('data', chunk => { responseData += chunk; });
      apiResponse.on('end', () => {
        if (apiResponse.statusCode >= 200 && apiResponse.statusCode < 300) {
          try {
            const parsed = JSON.parse(responseData);
            if (!parsed.id) throw new Error('Meta did not return a media ID.');
            resolve(parsed.id);
          } catch (error) {
            reject(new Error(`Could not read media upload response: ${responseData}`));
          }
        } else {
          reject(new Error(`WhatsApp rejected the upload: ${responseData}`));
        }
      });
    });

    mediaRequest.on('error', reject);
    mediaRequest.write(requestBody);
    mediaRequest.end();
  });
}

async function sendMediaMessage(to, mediaId, mediaType, filename, caption = '') {
  const cleanPhone = normalizePhone(to);
  if (!cleanPhone) throw new Error('The WhatsApp phone number is invalid.');

  const safeCaption = String(caption || '').trim().slice(0, 1024);
  const mediaObject = { id: mediaId };

  if (mediaType === 'document') {
    mediaObject.filename = sanitizeFilename(filename);
    if (safeCaption) mediaObject.caption = safeCaption;
  } else if ((mediaType === 'image' || mediaType === 'video') && safeCaption) {
    mediaObject.caption = safeCaption;
  }

  const bodyObject = {
    messaging_product: 'whatsapp',
    recipient_type: 'individual',
    to: cleanPhone,
    type: mediaType,
    [mediaType]: mediaObject
  };

  const body = JSON.stringify(bodyObject);
  const options = {
    hostname: 'graph.facebook.com',
    path: `/${WA_API_VERSION}/${PHONE_NUMBER_ID}/messages`,
    method: 'POST',
    headers: {
      Authorization: `Bearer ${WA_TOKEN}`,
      'Content-Type': 'application/json',
      'Content-Length': Buffer.byteLength(body)
    }
  };

  return new Promise((resolve, reject) => {
    const mediaSendRequest = https.request(options, apiResponse => {
      let responseData = '';
      apiResponse.on('data', chunk => { responseData += chunk; });
      apiResponse.on('end', () => {
        if (apiResponse.statusCode >= 200 && apiResponse.statusCode < 300) {
          try {
            const parsed = JSON.parse(responseData);
            resolve({
              responseData,
              whatsappMessageId: parsed.messages?.[0]?.id || null
            });
          } catch (error) {
            resolve({ responseData, whatsappMessageId: null });
          }
        } else {
          reject(new Error(`WhatsApp rejected the media message: ${responseData}`));
        }
      });
    });

    mediaSendRequest.on('error', reject);
    mediaSendRequest.write(body);
    mediaSendRequest.end();
  });
}

async function handleInboxMedia(request, response) {
  try {
    const rawBody = await readRequestBody(request, 36 * 1024 * 1024);
    const data = JSON.parse(rawBody || '{}');
    const phone = normalizePhone(data.phone);
    const filename = sanitizeFilename(data.fileName);
    const mimeType = String(data.mimeType || 'application/octet-stream').toLowerCase();
    const caption = String(data.caption || '').trim();
    const rawData = String(data.dataBase64 || '').trim();
    const encoded = rawData.startsWith('data:')
      ? rawData.slice(rawData.indexOf(',') + 1)
      : rawData;

    if (!phone) throw new Error('Please select a patient first.');
    if (!encoded) throw new Error('No attachment was selected.');

    let fileBuffer;
    try {
      fileBuffer = Buffer.from(encoded, 'base64');
    } catch (error) {
      throw new Error('The selected file could not be read.');
    }

    if (!fileBuffer.length) throw new Error('The selected file is empty.');

    let finalBuffer = fileBuffer;
    let finalMimeType = mimeType;
    let finalFilename = filename;
    let mediaType = getWhatsAppMediaType(finalMimeType);

    if (mediaType === 'audio') {
      const normalizedAudio = await normalizeAudioForWhatsApp(
        finalBuffer,
        finalMimeType,
        finalFilename
      );

      finalBuffer = normalizedAudio.fileBuffer;
      finalMimeType = normalizedAudio.mimeType;
      finalFilename = normalizedAudio.filename;
      mediaType = 'audio';
    }

    const limit = getMediaSizeLimitBytes(mediaType);
    if (finalBuffer.length > limit) {
      throw new Error(
        `${mediaType.charAt(0).toUpperCase() + mediaType.slice(1)} is too large. ` +
        `Maximum allowed here is ${Math.floor(limit / 1024 / 1024)} MB.`
      );
    }

    const mediaId = await uploadMediaToWhatsApp(
      finalBuffer,
      finalMimeType,
      finalFilename
    );

    const result = await sendMediaMessage(
      phone,
      mediaId,
      mediaType,
      finalFilename,
      caption
    );

    const displayMessage = encodeMediaMessage({
      mediaId,
      mediaType,
      filename: finalFilename,
      mimeType: finalMimeType,
      caption
    });

    await saveMessageToSupabase({
      phone,
      direction: 'outgoing',
      message: displayMessage,
      status: 'sent',
      replied: true,
      replyMessage: displayMessage,
      whatsappMessageId: result.whatsappMessageId,
      isRead: true
    });

    if (phone !== DR_MINA_PERSONAL) {
      await sendMessage(
        DR_MINA_PERSONAL,
        `\u{1F4E4} *Attachment Sent*\n\n` +
        `\u{1F464} Patient\n+${phone}\n\n` +
        `\u{1F4CE} File\n${finalFilename}`
      );
    }

    sendJson(response, 200, {
      success: true,
      mediaType,
      filename: finalFilename,
      whatsappMessageId: result.whatsappMessageId || null
    });
  } catch (error) {
    console.error('Inbox media error:', error.message);
    sendJson(response, 500, {
      success: false,
      error: error.message
    });
  }
}

/* =========================================================
   SEND COPY TO DR MINA
========================================================= */

async function forwardIncomingMessage(patientNumber, patientMessage) {
  if (patientNumber === DR_MINA_PERSONAL) {
    return;
  }

  const notification =
    `\u{1F4E5} *Patient Message Received*\n\n` +
    `\u{1F4C5} ${getDubaiTime()}\n\n` +
    `\u{1F464} Patient\n` +
    `+${patientNumber}\n\n` +
    `\u{1F4AC} Message\n` +
    `"${patientMessage}"`;

  await sendMessage(DR_MINA_PERSONAL, notification);

  console.log(
    `Patient message copied from ${patientNumber} to Dr Mina`
  );
}

async function sendPatientReplyWithCopy(
  patientNumber,
  replyMessage,
  actionDescription,
  databaseOptions = {}
) {
  const result = await sendMessage(patientNumber, replyMessage);

  await saveMessageToSupabase({
    phone: patientNumber,
    direction: 'outgoing',
    message: replyMessage,
    rating: databaseOptions.rating ?? null,
    status: databaseOptions.status || 'sent',
    googleReviewSent:
      databaseOptions.googleReviewSent || false,
    complaint: databaseOptions.complaint || null,
    replied: true,
    replyMessage,
    whatsappMessageId: result.whatsappMessageId
  });

  if (patientNumber === DR_MINA_PERSONAL) {
    return result;
  }

  const notification =
    `\u{1F4E4} *Reply Sent to Patient*\n\n` +
    `\u{1F4C5} ${getDubaiTime()}\n\n` +
    `\u{1F464} Patient\n` +
    `+${patientNumber}\n\n` +
    `\u2705 Action\n` +
    `${actionDescription}\n\n` +
    `\u{1F4AC} Reply sent\n` +
    `${replyMessage}`;

  await sendMessage(DR_MINA_PERSONAL, notification);

  console.log(
    `Outgoing reply copied for patient ${patientNumber}`
  );

  return result;
}

/* =========================================================
   GOOGLE SHEETS
========================================================= */

async function logToSheet(phone, rating, feedback, type) {
  try {
    const payload = JSON.stringify({
      date: getDubaiTime(),
      phone: `+${phone}`,
      rating,
      type,
      feedback: feedback || ''
    });

    const urlObject = new URL(SHEET_WEBHOOK);

    const options = {
      hostname: urlObject.hostname,
      path: urlObject.pathname + urlObject.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload)
      }
    };

    return new Promise(resolve => {
      const sheetRequest = https.request(options, sheetResponse => {
        let responseData = '';

        sheetResponse.on('data', chunk => {
          responseData += chunk;
        });

        sheetResponse.on('end', () => {
          console.log(
            `Google Sheet updated: ${type} | +${phone} | Rating: ${rating}`
          );

          resolve(responseData);
        });
      });

      sheetRequest.on('error', error => {
        console.error(
          'Google Sheets connection error:',
          error.message
        );

        resolve();
      });

      sheetRequest.write(payload);
      sheetRequest.end();
    });
  } catch (error) {
    console.error(
      'Google Sheets logging error:',
      error.message
    );
  }
}

/* =========================================================
   INBOX API
========================================================= */

async function getInboxMessages(response, url) {
  if (!supabase) {
    sendJson(response, 503, {
      success: false,
      error: 'Supabase is not connected.'
    });
    return;
  }

  const phone = normalizePhone(url.searchParams.get('phone'));
  const limitRequested = Number(url.searchParams.get('limit') || 1000);
  const limit = Math.min(Math.max(limitRequested, 1), 2000);

  let query = supabase
    .from('messages')
    .select(
      'phone,patient_name,direction,message,rating,status,google_review_sent,complaint,replied,reply_message,whatsapp_message_id,is_read,created_timestamp'
    )
    .order('created_timestamp', { ascending: false })
    .limit(limit);

  if (phone) {
    query = query.eq('phone', `+${phone}`);
  }

  const { data, error } = await query;

  if (error) {
    console.error('Inbox fetch error:', error.message);
    sendJson(response, 500, {
      success: false,
      error: error.message
    });
    return;
  }

  sendJson(response, 200, {
    success: true,
    messages: (data || []).reverse()
  });
}

async function handleInboxReply(request, response) {
  try {
    const rawBody = await readRequestBody(request);
    const data = JSON.parse(rawBody || '{}');

    const phone = normalizePhone(data.phone);
    const message = String(data.message || '').trim();

    if (!phone) {
      sendJson(response, 400, {
        success: false,
        error: 'Please select a patient first.'
      });
      return;
    }

    if (!message) {
      sendJson(response, 400, {
        success: false,
        error: 'The reply cannot be empty.'
      });
      return;
    }

    if (message.length > 4096) {
      sendJson(response, 400, {
        success: false,
        error: 'The reply is too long.'
      });
      return;
    }

    const result = await sendPatientReplyWithCopy(
      phone,
      message,
      'Manual reply sent from Dr Mina Inbox.',
      {
        status: 'manual_inbox_reply'
      }
    );

    sendJson(response, 200, {
      success: true,
      whatsappMessageId: result?.whatsappMessageId || null
    });
  } catch (error) {
    console.error('Inbox reply error:', error.message);

    sendJson(response, 500, {
      success: false,
      error: error.message
    });
  }
}


async function handleInboxQuotedReply(request, response) {
  try {
    const rawBody = await readRequestBody(request);
    const data = JSON.parse(rawBody || '{}');

    const phone = normalizePhone(data.phone);
    const message = String(data.message || '').trim();
    const contextMessageId = String(data.contextMessageId || '').trim();

    if (!phone || !message || !contextMessageId) {
      sendJson(response, 400, {
        success: false,
        error: 'Reply information is incomplete.'
      });
      return;
    }

    const result = await sendMessage(phone, message, contextMessageId);

    await saveMessageToSupabase({
      phone,
      direction: 'outgoing',
      message,
      status: 'manual_inbox_reply',
      replied: true,
      replyMessage: message,
      whatsappMessageId: result.whatsappMessageId
    });

    sendJson(response, 200, {
      success: true,
      whatsappMessageId: result.whatsappMessageId
    });
  } catch (error) {
    console.error('Quoted reply error:', error.message);
    sendJson(response, 500, {
      success: false,
      error: error.message
    });
  }
}

/* =========================================================
   PATIENT NAME
========================================================= */

async function updatePatientName(request, response) {
  try {
    if (!supabase) {
      sendJson(response, 503, {
        success: false,
        error: 'Supabase is not connected.'
      });
      return;
    }

    const rawBody = await readRequestBody(request);
    const data = JSON.parse(rawBody || '{}');
    const phone = normalizePhone(data.phone);
    const patientName = String(data.patientName || '').trim();

    if (!phone) {
      sendJson(response, 400, {
        success: false,
        error: 'Invalid phone number.'
      });
      return;
    }

    if (!patientName) {
      sendJson(response, 400, {
        success: false,
        error: 'Please enter the patient name.'
      });
      return;
    }

    if (patientName.length > 100) {
      sendJson(response, 400, {
        success: false,
        error: 'The patient name must be 100 characters or fewer.'
      });
      return;
    }

    const { data: updatedRows, error } = await supabase
      .from('messages')
      .update({ patient_name: patientName })
      .eq('phone', `+${phone}`)
      .select('phone');

    if (error) throw error;

    if (!updatedRows?.length) {
      sendJson(response, 404, {
        success: false,
        error: 'No conversation was found for this phone number.'
      });
      return;
    }

    sendJson(response, 200, {
      success: true,
      patientName,
      updatedMessages: updatedRows.length
    });
  } catch (error) {
    console.error('Patient name update error:', error.message);
    sendJson(response, 500, {
      success: false,
      error: error.message
    });
  }
}

/* =========================================================
   READ / UNREAD AND DELIVERY STATUS
========================================================= */

async function markConversationRead(request, response) {
  try {
    const rawBody = await readRequestBody(request);
    const data = JSON.parse(rawBody || '{}');
    const phone = normalizePhone(data.phone);
    const isRead = data.isRead !== false;

    if (!phone) {
      sendJson(response, 400, { success: false, error: 'Invalid phone number.' });
      return;
    }

    let query = supabase
      .from('messages')
      .update({ is_read: isRead })
      .eq('phone', `+${phone}`)
      .eq('direction', 'incoming');

    if (!isRead) {
      const { data: latest, error: latestError } = await supabase
        .from('messages')
        .select('whatsapp_message_id,created_timestamp')
        .eq('phone', `+${phone}`)
        .eq('direction', 'incoming')
        .order('created_timestamp', { ascending: false })
        .limit(1);

      if (latestError) throw latestError;
      const latestMessage = latest?.[0];
      if (!latestMessage) {
        sendJson(response, 200, { success: true });
        return;
      }

      query = supabase
        .from('messages')
        .update({ is_read: false })
        .eq('phone', `+${phone}`)
        .eq('direction', 'incoming')
        .eq('created_timestamp', latestMessage.created_timestamp);
    }

    const { error } = await query;
    if (error) throw error;
    sendJson(response, 200, { success: true });
  } catch (error) {
    console.error('Read/unread update error:', error.message);
    sendJson(response, 500, { success: false, error: error.message });
  }
}

// Delivery diagnostics: log the recipient and Meta's structured failure details.
// Do not log message bodies, access tokens, or the complete webhook payload.
function getWhatsAppDeliveryError(item) {
  const errors = Array.isArray(item?.errors) ? item.errors : [];
  if (!errors.length) return null;
  return errors.map(error => ({
    code: error.code ?? null,
    title: String(error.title || '').slice(0, 200),
    message: String(error.message || '').slice(0, 300),
    detail: String(error.error_data?.details || '').slice(0, 400)
  }));
}

async function updateWhatsAppStatuses(statuses) {
  if (!supabase || !Array.isArray(statuses)) return;

  for (const item of statuses) {
    const id = item?.id;
    const status = item?.status;
    if (!id || !status) continue;

    const recipient = normalizePhone(item.recipient_id);
    const failureDetails = getWhatsAppDeliveryError(item);
    console.log('WhatsApp delivery webhook:', JSON.stringify({
      recipient: recipient ? `+${recipient}` : 'not supplied',
      messageId: id,
      status,
      ...(failureDetails ? { errors: failureDetails } : {})
    }));

    const { error } = await supabase
      .from('messages')
      .update({ status })
      .eq('whatsapp_message_id', id);

    if (status === 'failed' && failureDetails?.length) {
      const reason = failureDetails.map(e =>
        `Meta ${e.code ?? 'error'}: ${e.title || e.message || e.detail || 'Delivery failed'}`
      ).join('; ').slice(0, 700);
      const { error: testError } = await supabase
        .from('messages')
        .update({ reply_message: reason })
        .eq('whatsapp_message_id', id)
        .eq('message', CAMPAIGN_TEST_MARKER);
      if (testError) console.error('Test failure detail save error:', testError.message);
    }

    if (error) {
      console.error('WhatsApp status update error:', error.message);
    } else {
      console.log(`WhatsApp message ${id} updated to ${status}`);
    }
  }
}

/* =========================================================
   CAMPAIGN TRACKING (READ-ONLY; BULK SENDING DISABLED)
========================================================= */

const CAMPAIGN_TEST_MARKER = '__PATIENT_CONNECT_SINGLE_TEMPLATE_TEST__:dr_mina_review_request';

// Separate test-message history from real bulk campaign history.
async function getCampaignTestHistory(response) {
  if (!supabase) {
    sendJson(response, 503, { success: false, error: 'Supabase is not connected.' });
    return;
  }
  const { data, error } = await supabase
    .from('messages')
    .select('phone,status,whatsapp_message_id,reply_message,created_timestamp')
    .eq('direction', 'outgoing')
    .eq('message', CAMPAIGN_TEST_MARKER)
    .order('created_timestamp', { ascending: false })
    .limit(100);
  if (error) {
    console.error('Campaign test history error:', error.message);
    sendJson(response, 500, { success: false, error: 'Could not load test history.' });
    return;
  }
  // Reconcile legacy test rows where Meta's failure reason was saved but
  // the status remained 'accepted' (for example, due to webhook timing).
  // The failure reason is evidence of a failed delivery, not acceptance.
  const tests = data || [];
  for (const test of tests) {
    if (test.status === 'accepted' && /^Meta \d+:/i.test(String(test.reply_message || ''))) {
      test.status = 'failed';
      if (test.whatsapp_message_id) {
        const { error: repairError } = await supabase
          .from('messages')
          .update({ status: 'failed' })
          .eq('whatsapp_message_id', test.whatsapp_message_id)
          .eq('message', CAMPAIGN_TEST_MARKER)
          .eq('status', 'accepted');
        if (repairError) console.error('Test status reconciliation error:', repairError.message);
      }
    }
  }
  sendJson(response, 200, { success: true, tests });
}

async function getCampaignHistory(response, url) {
  if (!supabase) {
    sendJson(response, 503, { success: false, error: 'Supabase is not connected.' });
    return;
  }

  const campaignId = url.searchParams.get('campaign_id');
  if (campaignId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(campaignId)) {
    sendJson(response, 400, { success: false, error: 'Invalid campaign ID.' });
    return;
  }

  try {
    if (campaignId) {
      const { data, error } = await supabase
        .from('review_campaign_recipients')
        .select('id,campaign_id,phone,patient_names,file_numbers,consent_verified,status,whatsapp_message_id,error_message,created_at,attempted_at,updated_at')
        .eq('campaign_id', campaignId)
        .order('created_at', { ascending: true })
        .limit(1000);
      if (error) throw error;
      sendJson(response, 200, { success: true, recipients: data || [] });
    } else {
      const { data, error } = await supabase
        .from('review_campaigns')
        .select('id,name,status,created_at,started_at,completed_at')
        .order('created_at', { ascending: false })
        .limit(100);
      if (error) throw error;
      sendJson(response, 200, { success: true, campaigns: data || [] });
    }
  } catch (error) {
    console.error('Campaign history error:', error.message);
    sendJson(response, 500, { success: false, error: 'Could not load campaign history.' });
  }
}

// Meta may deliver webhook events out of order. Never downgrade a confirmed
// delivered/read status, and never retry uncertain sends automatically.
async function updateCampaignDeliveryStatuses(statuses) {
  if (!supabase || !Array.isArray(statuses)) return;
  const rank = { pending: 0, sending: 1, unknown: 1, accepted: 2, sent: 3, delivered: 4, read: 5 };
  for (const item of statuses) {
    const id = String(item?.id || '');
    const status = String(item?.status || '');
    if (!id || !['sent', 'delivered', 'read', 'failed'].includes(status)) continue;
    try {
      const { data: rows, error: lookupError } = await supabase
        .from('review_campaign_recipients')
        .select('id,status')
        .eq('whatsapp_message_id', id)
        .limit(1);
      if (lookupError) throw lookupError;
      const row = rows?.[0];
      if (!row) continue;
      if (row.status === 'read' || (status === 'failed' && ['delivered', 'read'].includes(row.status))) continue;
      if (status !== 'failed' && (rank[row.status] ?? -1) >= rank[status]) continue;
      const { error } = await supabase
        .from('review_campaign_recipients')
        .update({ status, updated_at: new Date().toISOString(),
          ...(status === 'failed' ? { error_message: (getWhatsAppDeliveryError(item)?.map(e => [e.code, e.title, e.detail || e.message].filter(Boolean).join(': ')).join(' | ') || 'Meta reported delivery failure; no error details supplied.').slice(0, 900) } : {}) })
        .eq('id', row.id)
        .eq('status', row.status);
      if (error) throw error;
    } catch (error) {
      console.error('Campaign delivery update error:', error.message);
    }
  }
}

/* =========================================================
   WEB SERVER
========================================================= */

/* =========================================================
   CAMPAIGN RESERVATION LEDGER — READINESS CHECK ONLY
   Bulk sending remains disabled. This does not reserve or send.
========================================================= */
async function getCampaignReservationReadiness(response) {
  if (!supabase) {
    sendJson(response, 503, { success: false, error: 'Supabase is not connected.' });
    return;
  }
  try {
    const { error } = await supabase
      .from('patient_connect_send_reservations')
      .select('id', { head: true, count: 'exact' })
      .limit(1);
    if (error) throw error;
    sendJson(response, 200, {
      success: true,
      reservationLedger: 'accessible',
      bulkSending: 'locked',
      note: 'Database reachable. Duplicate enforcement requires atomic reservation before every future send.'
    });
  } catch (error) {
    console.error('Reservation readiness error:', error.message);
    sendJson(response, 503, { success: false, error: 'Reservation table is not accessible. Check Supabase SQL and server credentials.' });
  }
}

// Reservation primitive: a single INSERT, never a check-then-insert.
// Only future trusted, verified consent records may supply these flags.
async function reserveCampaignRecipient({ campaignId, phone, consentAttested, optedOut }) {
  if (!supabase) throw new Error('Reservation database unavailable.');
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(campaignId) ||
      !/^[0-9]{10,15}$/.test(phone) || consentAttested !== true || optedOut !== false) {
    throw new Error('Invalid reservation or consent not established.');
  }
  const { data, error } = await supabase.from('patient_connect_send_reservations')
    .insert({ campaign_id: campaignId, phone, consent_attested: true, opted_out: false, state: 'reserved' })
    .select('id').single();
  if (error?.code === '23505') return { reserved: false, duplicate: true };
  if (error || !data?.id) throw new Error('Reservation failed; sending must remain blocked.');
  return { reserved: true, id: data.id };
}

// Campaign-only safety latch. The persisted lock defaults to closed; no unlock route.
let campaignSafetyTripped = false;
async function tripCampaignSafety() {
  campaignSafetyTripped = true;
  try {
    if (!supabase) throw new Error('Unavailable');
    const {error} = await supabase.rpc('pc_lock_campaign_sending');
    if (error) throw error;
  } catch (_) {
    console.error('Campaign safety lock persistence unavailable; local latch closed.');
  }
}
async function campaignSafetyStatus() {
  if (campaignSafetyTripped || !supabase) return {locked:true,reason:'Safety reconciliation required'};
  try {
    const {data,error} = await supabase.from('patient_connect_campaign_safety')
      .select('locked,reason').eq('id',1).single();
    if (error || !data || data.locked !== false) return {locked:true,reason:'Campaign release not approved or safety locked'};
    return {locked:false,reason:'Safety gate open'};
  } catch (_) { return {locked:true,reason:'Safety database unavailable'}; }
}

// Fail closed: this release permits only the explicitly configured self-test.
function pilotScopeMatches(campaignId, phones) {
  const allowedCampaign=process.env.PC_PILOT_CAMPAIGN_ID || '';
  const allowedPhone=process.env.PC_PILOT_PHONE || '';
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(allowedCampaign)
    && /^[1-9][0-9]{9,14}$/.test(allowedPhone)
    && campaignId===allowedCampaign && Array.isArray(phones)
    && phones.length===1 && phones[0]===allowedPhone;
}

// Single-recipient pilot transport. No retries, and no automatic campaign execution.
function validPilotGreeting(value) {
  return typeof value==='string' && value.length>=1 && value.length<=60 &&
    (value==='your child' || value==='your family' || /^\p{L}[\p{L}\p{M}'’-]*$/u.test(value));
}
async function sendClaimedPilotTemplate(phone,greeting) {
  if (!validPilotGreeting(greeting)) throw new Error('Invalid pilot greeting');
  const payload = JSON.stringify({
    messaging_product:'whatsapp',to:phone,type:'template',
    template:{name:'dr_mina_review_request',language:{code:'en'},
      components:[{type:'body',parameters:[{type:'text',text:greeting}]}]}
  });
  return new Promise(resolve=>{
    const req=https.request({hostname:'graph.facebook.com',path:`/${WA_API_VERSION}/${PHONE_NUMBER_ID}/messages`,method:'POST',headers:{Authorization:`Bearer ${WA_TOKEN}`,'Content-Type':'application/json','Content-Length':Buffer.byteLength(payload)}},res=>{
      let data='';res.on('data',chunk=>{data+=chunk;if(data.length>65536)req.destroy()});
      res.on('error',()=>resolve({state:'unknown',messageId:null}));
      res.on('aborted',()=>resolve({state:'unknown',messageId:null}));
      res.on('end',()=>{
        let parsed;try{parsed=JSON.parse(data)}catch(_){parsed={}}
        const id=parsed.messages?.[0]?.id;
        if(res.statusCode>=200 && res.statusCode<300 && typeof id==='string' && id.length>0 && id.length<=512)
          return resolve({state:'accepted',messageId:id});
        resolve({state:'unknown',messageId:null});
      });
    });
    req.on('error',()=>resolve({state:'unknown',messageId:null}));
    req.setTimeout(15000,()=>req.destroy());
    req.end(payload);
  });
}
async function attemptPilotRecipient(campaignId,phone) {
  if (!pilotScopeMatches(campaignId,[phone])) return {status:'locked',attempted:false};
  if (process.env.PC_PILOT_ENABLED !== 'true' || !WA_TOKEN || !PHONE_NUMBER_ID || !supabase)
    return {status:'locked',attempted:false};
  if ((await campaignSafetyStatus()).locked) return {status:'locked',attempted:false};
  const {data:claimed,error} = await supabase.rpc('pc_claim_pilot_recipient',{p_campaign:campaignId,p_phone:phone});
  if(error) throw new Error('Reservation outcome not confirmed; inspect campaign history.');
  if(claimed!==true) return {status:'blocked',attempted:false};
  let outcome={state:'failed',messageId:null};
  let attempted=false;
  try {
    const consent=await getCampaignConsent(phone);
    const gate=await campaignSafetyStatus();
    if(consent.consentAttested && !consent.optedOut && !gate.locked && !campaignSafetyTripped) {
      const {data:recipient,error:greetingError}=await supabase.from('review_campaign_recipients')
        .select('patient_names').eq('campaign_id',campaignId).eq('phone',phone).single();
      if (greetingError || !recipient) throw new Error('Greeting lookup unavailable');
      const greeting=recipient.patient_names===null?'your child':recipient.patient_names;
      if (!validPilotGreeting(greeting)) throw new Error('Invalid saved greeting');
      attempted=true;
      outcome=await sendClaimedPilotTemplate(phone,greeting);
    }
  } catch (_) {outcome={state:attempted?'unknown':'failed',messageId:null};}
  const {error:finishError}=await supabase.rpc('pc_finish_pilot_attempt',{
    p_campaign:campaignId,p_phone:phone,p_state:outcome.state,p_message_id:outcome.messageId
  });
  if(finishError){await tripCampaignSafety();throw new Error('Attempt outcome not recorded; sending locked for reconciliation. Do not retry.');}
  await tripCampaignSafety(); // One claim consumes the self-test release, including uncertain outcomes.
  return {status:outcome.state,attempted,messageId:outcome.messageId};
}

// Read authoritative consent from the permanent registry; fail closed.
async function getCampaignConsent(phone) {
  if (!supabase || !/^[0-9]{10,15}$/.test(phone)) throw new Error('Consent lookup unavailable.');
  const { data, error } = await supabase.from('patient_connect_contacts')
    .select('consent_verified,consent_date,consent_source,consent_verified_by,opted_out')
    .eq('phone', phone).maybeSingle();
  if (error) throw new Error('Consent lookup failed.');
  return { consentAttested: data?.consent_verified === true && Boolean(data.consent_date && data.consent_source && data.consent_verified_by), optedOut: data?.opted_out !== false };
}

// Exact unsubscribe commands; do not interpret ordinary clinical text as STOP.
function isOptOutCommand(text) {
  const normalized = String(text || '').normalize('NFKC').toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, '')
    .replace(/[.!?،؟]+$/g, '').trim().replace(/\s+/g, ' ');
  return new Set(['stop', 'unsubscribe', 'opt out', 'opt-out', 'cancel subscription',
    'إلغاء الاشتراك', 'الغاء الاشتراك', 'إيقاف الرسائل', 'ايقاف الرسائل', 'وقف الرسائل']).has(normalized);
}

async function recordContactOptOut(phone, source, actor) {
  const cleanPhone = normalizePhone(phone);
  if (!supabase || !/^[1-9][0-9]{9,14}$/.test(cleanPhone)) throw new Error('Opt-out registry unavailable or invalid phone.');
  try {
    const {error} = await supabase.rpc('pc_change_consent', {
      p_phone: cleanPhone, p_action: 'opt_out', p_source: source,
      p_actor: actor, p_consent_date: null, p_expected_version: null
    });
    if (!error) return;
  } catch (_) { /* Preserve withdrawal even if the audit transaction is unavailable. */ }
  await tripCampaignSafety();
  const now = new Date().toISOString();
  const {error} = await supabase.from('patient_connect_contacts').upsert({
    phone: cleanPhone, consent_verified: false, opted_out: true, opted_out_at: now, updated_at: now
  }, {onConflict: 'phone', defaultToNull: false});
  console.error('CONSENT AUDIT FAILURE: withdrawal transaction failed; fallback registry write ' + (error ? 'failed' : 'succeeded') + '. Audit reconciliation required.');
  throw new Error('Opt-out audit unavailable. Refresh status before retrying.');
}

async function isContactOptedOut(phone) {
  if (!supabase) throw new Error('Opt-out lookup unavailable.');
  const {data, error} = await supabase.from('patient_connect_contacts')
    .select('opted_out').eq('phone', normalizePhone(phone)).maybeSingle();
  if (error) throw new Error('Opt-out lookup failed.');
  return data?.opted_out === true;
}

// Read-only registry readiness check: no patient records returned or modified.
async function checkContactRegistry(response) {
  try {
    if (!supabase) throw new Error('Database unavailable.');
    const { error } = await supabase.from('patient_connect_contacts')
      .select('phone,consent_verified,consent_date,consent_source,consent_verified_by,opted_out', { head: true, count: 'exact' }).limit(1);
    if (error) throw error;
    sendJson(response, 200, { success: true, contactRegistry: 'accessible', messagesSent: 0, bulkSending: 'locked', testVersion: 'registry-read-v1' });
  } catch (_) {
    sendJson(response, 503, { success: false, contactRegistry: 'unavailable', messagesSent: 0, bulkSending: 'locked' });
  }
}

// Synthetic dry run only: no user-supplied recipients and no Meta API call.
async function testCampaignReservation(response) {
  const campaignId = crypto.randomUUID();
  const phone = '0000000000'; // deliberately non-dialable synthetic identifier
  let result;
  try {
    const args = { campaignId, phone, consentAttested: true, optedOut: false };
    const attempts = await Promise.allSettled([reserveCampaignRecipient(args), reserveCampaignRecipient(args)]);
    const successes = attempts.filter(x => x.status === 'fulfilled' && x.value.reserved).length;
    const duplicates = attempts.filter(x => x.status === 'fulfilled' && x.value.duplicate).length;
    const blocked = async (flags, testPhone) => {
      try {
        await reserveCampaignRecipient({ campaignId, phone: testPhone, ...flags });
        return false;
      } catch (error) {
        return error.message === 'Invalid reservation or consent not established.';
      }
    };
    const consentBlocked = await blocked({ consentAttested: false, optedOut: false }, '0000000001');
    const optOutBlocked = await blocked({ consentAttested: true, optedOut: true }, '0000000002');
    const { count, error: countError } = await supabase.from('patient_connect_send_reservations')
      .select('id', { head: true, count: 'exact' }).eq('campaign_id', campaignId);
    if (countError) throw countError;
    result = { success: successes === 1 && duplicates === 1 && consentBlocked && optOutBlocked && count === 1,
      reservationsCreated: successes, duplicatesBlocked: duplicates, consentBlocked, optOutBlocked,
      ledgerRows: count, messagesSent: 0, bulkSending: 'locked', testVersion: 'consent-optout-v2' };
  } catch (_) {
    result = { success: false, messagesSent: 0, bulkSending: 'locked' };
  }
  try {
    const { error } = await supabase.from('patient_connect_send_reservations').delete().eq('campaign_id', campaignId);
    if (error) throw error;
    result.cleanup = 'complete';
  } catch (_) { result.cleanup = 'failed'; result.success = false; result.syntheticCampaignId = campaignId; }
  sendJson(response, result.success ? 200 : 503, result);
}

// Synthetic registry integration test. Never calls WhatsApp.
async function testContactRegistry(response) {
  const phones = Array.from({length: 4}, () => '000' + crypto.randomInt(100000000, 999999999));
  const owned = [];
  const result = {success: false, messagesSent: 0, bulkSending: 'locked', testVersion: 'registry-write-v2'};
  const allowed = async phone => {
    const flags = await getCampaignConsent(phone);
    return flags.consentAttested === true && flags.optedOut === false;
  };
  try {
    if (!supabase || new Set(phones).size !== 4) throw new Error('Test setup failed');
    const table = () => supabase.from('patient_connect_contacts');
    const {data: existing, error: lookupError} = await table().select('phone').in('phone', phones);
    if (lookupError || existing.length) throw new Error('Synthetic identifier collision or lookup failure');
    const evidence = {consent_verified: true, consent_date: new Date().toISOString(), consent_source: 'SYNTHETIC_TEST', consent_verified_by: 'SYNTHETIC_TEST'};
    for (const [i, flags] of [evidence, {consent_verified:false}, {...evidence, consent_verified:false, opted_out:true}].entries()) {
      const {error} = await table().insert({phone:phones[i], ...flags});
      if (error) throw new Error('Synthetic insert failed');
      owned.push(phones[i]);
    }
    result.verifiedAllowed = await allowed(phones[0]);
    result.unverifiedBlocked = !(await allowed(phones[1]));
    result.optedOutBlocked = !(await allowed(phones[2]));
    result.unknownBlocked = !(await allowed(phones[3]));
    const {error: updateError} = await table().update({consent_verified:false, opted_out:true, opted_out_at:new Date().toISOString(), updated_at:new Date().toISOString()}).eq('phone',phones[0]);
    if (updateError) throw new Error('Synthetic update failed');
    result.revokedConsentBlocked = !(await allowed(phones[0]));
    result.success = ['verifiedAllowed','unverifiedBlocked','optedOutBlocked','unknownBlocked','revokedConsentBlocked'].every(k => result[k] === true);
  } catch (error) { result.error = error.message; }
  finally {
    try {
      if (owned.length) {
        const {error} = await supabase.from('patient_connect_contacts').delete().in('phone',owned);
        if (error) throw error;
        const {data,error:checkError} = await supabase.from('patient_connect_contacts').select('phone').in('phone',owned);
        if (checkError || data.length) throw new Error('Cleanup verification failed');
      }
      result.cleanup = 'complete';
    } catch (_) { result.cleanup = 'failed'; result.success = false; result.syntheticPhones = owned; }
  }
  sendJson(response, result.success ? 200 : 503, result);
}

const server = http.createServer(async (request, response) => {
  const url = new URL(
    request.url,
    `http://${request.headers.host}`
  );

  // Contact management is independent of WhatsApp transport and campaign consent.
  if (['/api/inbox/profile','/api/inbox/profile-index','/api/inbox/profile-import'].includes(url.pathname)) {
    if (!requireAuthentication(request,response,true)) return;
    const session=verifySession(parseCookies(request).drmina_session);
    if (!INBOX_USERNAME || !INBOX_PASSWORD || session?.username!==INBOX_USERNAME)
      return sendJson(response,403,{success:false,error:'Authorised inbox account required.'});
    return contactProfile.handle({db:supabase,request,response,url,readBody:readRequestBody,sendJson,actor:session.username});
  }
  if (request.method==='GET' && url.pathname==='/contact-profile-ui.js') {
    if (!requireAuthentication(request,response,true)) return;
    response.writeHead(200,{'Content-Type':'application/javascript; charset=utf-8','Cache-Control':'no-store'});
    response.end(fs.readFileSync(path.join(__dirname,'contact-profile-ui.js'),'utf8'));
    return;
  }

  /* Health check */

  if (request.method === 'GET' && url.pathname === '/health') {
    sendJson(response, 200, {
      success: true,
      service: 'Dr Mina Review Assistant',
      release: 'contact-workspace-v1'
    });
    return;
  }

  /* Login page */

  if (request.method === 'GET' && url.pathname === '/login') {
    if (isAuthenticated(request)) {
      response.writeHead(302, { Location: '/inbox' });
      response.end();
      return;
    }

    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    response.end(renderLoginPage());
    return;
  }

  /* Login submission */

  if (request.method === 'POST' && url.pathname === '/login') {
    try {
      const rawBody = await readRequestBody(request);
      const form = new URLSearchParams(rawBody);
      const username = form.get('username') || '';
      const password = form.get('password') || '';

      const loginIsValid =
        INBOX_USERNAME &&
        INBOX_PASSWORD &&
        safeEqual(username, INBOX_USERNAME) &&
        safeEqual(password, INBOX_PASSWORD);

      if (!loginIsValid) {
        response.writeHead(401, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store'
        });
        response.end(
          renderLoginPage('Incorrect username or password.')
        );
        return;
      }

      const token = signSession({
        username,
        exp: Date.now() + 24 * 60 * 60 * 1000
      });

      response.writeHead(302, {
        Location: '/inbox',
        'Set-Cookie':
          `drmina_session=${encodeURIComponent(token)}; ` +
          'HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=86400',
        'Cache-Control': 'no-store'
      });
      response.end();
    } catch (error) {
      response.writeHead(400, {
        'Content-Type': 'text/html; charset=utf-8'
      });
      response.end(renderLoginPage('Unable to log in.'));
    }

    return;
  }

  /* Logout */

  if (request.method === 'POST' && url.pathname === '/logout') {
    response.writeHead(302, {
      Location: '/login',
      'Set-Cookie':
        'drmina_session=; HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=0'
    });
    response.end();
    return;
  }

  /* Inbox page */

  if (request.method === 'GET' && url.pathname === '/inbox') {
    if (!requireAuthentication(request, response)) {
      return;
    }

    if (!fs.existsSync(INBOX_FILE)) {
      response.writeHead(500, {
        'Content-Type': 'text/plain; charset=utf-8'
      });
      response.end('inbox.html was not found.');
      return;
    }

    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    });
    response.end(fs.readFileSync(INBOX_FILE));
    return;
  }

  /* Campaign preparation page: no bulk sends are enabled in this release. */
  if (request.method === 'GET' && url.pathname === '/campaigns') {
    if (!requireAuthentication(request, response)) return;
    response.writeHead(200, {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff'
    });
    response.end(fs.readFileSync(path.join(__dirname, 'campaigns.html')));
    return;
  }

  // Read-only consent preferences for the authenticated inbox.
  if (request.method === 'GET' && url.pathname === '/api/inbox/consent') {
    if (!requireAuthentication(request, response, true)) return;
    const phone = normalizePhone(url.searchParams.get('phone'));
    if (!/^[1-9][0-9]{9,14}$/.test(phone)) {
      sendJson(response, 400, {success:false,error:'Invalid phone number.'}); return;
    }
    try {
      if (!supabase) throw new Error('Database unavailable');
      const {data,error} = await supabase.from('patient_connect_contacts')
        .select('consent_verified,consent_date,consent_source,consent_verified_by,opted_out,opted_out_at,updated_at')
        .eq('phone',phone).maybeSingle();
      if (error) throw error;
      const verified = data?.consent_verified === true && Boolean(data.consent_date && data.consent_source && data.consent_verified_by);
      const status = !data ? 'unknown' : data.opted_out === true ? 'opted_out' : verified && data.opted_out === false ? 'verified' : 'unverified';
      sendJson(response,200,{success:true,status,contact:data});
    } catch (_) {
      sendJson(response,503,{success:false,error:'Consent registry unavailable.'});
    }
    return;
  }

  // Explicit review-request consent changes; never sends a message.
  if (request.method === 'POST' && url.pathname === '/api/inbox/consent') {
    if (!requireAuthentication(request, response, true)) return;
    if (request.headers['sec-fetch-site'] !== 'same-origin' ||
        !String(request.headers['content-type'] || '').startsWith('application/json')) {
      sendJson(response,403,{success:false,error:'Same-origin JSON request required.'}); return;
    }
    try {
      const b = JSON.parse(await readRequestBody(request, 8192));
      const phone = normalizePhone(b.phone);
      if (!/^[1-9][0-9]{9,14}$/.test(phone) || !['opt_in','opt_out'].includes(b.action) || b.confirm !== true) {
        sendJson(response,400,{success:false,error:'Invalid or unconfirmed preference change.'}); return;
      }
      if (!supabase) throw new Error('Registry unavailable');
      const session = verifySession(parseCookies(request).drmina_session);
      if (!session?.username) { sendJson(response,403,{success:false,error:'Authenticated actor required.'}); return; }
      if (b.action === 'opt_out') {
        await recordContactOptOut(phone, 'Manual opt-out recorded in inbox', session.username);
      } else {
        const source = typeof b.source === 'string' ? b.source.trim() : '';
        const date = new Date(b.date);
        if (source.length < 5 || source.length > 500 || typeof b.date !== 'string' || !Number.isFinite(date.getTime()) || date.getTime() > Date.now() || !session?.username) {
          sendJson(response,400,{success:false,error:'Provide valid consent date and evidence.'}); return;
        }
        if (b.version !== null && (typeof b.version !== 'string' || !Number.isFinite(Date.parse(b.version)))) {
          sendJson(response,400,{success:false,error:'Refresh consent status first.'}); return;
        }
        const result = await supabase.rpc('pc_change_consent', {
          p_phone: phone, p_action: 'opt_in', p_source: source,
          p_actor: session.username, p_consent_date: date.toISOString(),
          p_expected_version: b.version
        });
        if (result.error) {
          sendJson(response,409,{success:false,error:'Consent not saved. Refresh and check the registry.'}); return;
        }
      }
      sendJson(response,200,{success:true,messagesSent:0,bulkSending:'locked'});
    } catch (_) { sendJson(response,503,{success:false,error:'Preference update unavailable. Refresh before retrying.'}); }
    return;
  }

  if (request.method === 'GET' && url.pathname === '/api/campaigns/contacts/check') {
    if (!requireAuthentication(request, response, true)) return;
    await checkContactRegistry(response);
    return;
  }

  if (request.method === 'POST' && url.pathname === '/api/campaigns/contacts/test') {
    if (!requireAuthentication(request, response, true)) return;
    try {
      const body = JSON.parse(await readRequestBody(request, 1024));
      if (body.confirm !== 'TEST_REGISTRY_ONLY') return sendJson(response, 400, {success:false});
      await testContactRegistry(response);
    } catch (_) { sendJson(response, 400, {success:false}); }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/campaigns/registry-test') {
    if (!requireAuthentication(request, response)) return;
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    response.end(`<!doctype html><meta charset="utf-8"><title>Registry test</title><h1>Contact registry dry run</h1><p>Synthetic contacts only. No WhatsApp messages will be sent.</p><button id="run">Run registry test</button><pre id="result"></pre><script>document.getElementById('run').onclick=async function(){this.disabled=true;try{const r=await fetch('/api/campaigns/contacts/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:'TEST_REGISTRY_ONLY'})});document.getElementById('result').textContent=JSON.stringify(await r.json(),null,2)}catch(e){document.getElementById('result').textContent='Test request failed'}finally{this.disabled=false}};</script>`);
    return;
  }

  /* Verify the reservation ledger exists. No contacts are written or sent. */
  if (request.method === 'GET' && url.pathname === '/api/campaigns/reservations/check') {
    if (!requireAuthentication(request, response, true)) return;
    await getCampaignReservationReadiness(response);
    return;
  }

  /* Explicit authenticated synthetic reservation test; never sends messages. */
  if (request.method === 'POST' && url.pathname === '/api/campaigns/reservations/test') {
    if (!requireAuthentication(request, response, true)) return;
    try {
      const body = JSON.parse(await readRequestBody(request, 1024));
      if (body.confirm !== 'TEST_RESERVATION_ONLY') return sendJson(response, 400, { success: false });
      await testCampaignReservation(response);
    } catch (_) { sendJson(response, 400, { success: false }); }
    return;
  }
  if (request.method === 'GET' && url.pathname === '/campaigns/reservation-test') {
    if (!requireAuthentication(request, response)) return;
    response.writeHead(200, {'Content-Type':'text/html; charset=utf-8','Cache-Control':'no-store'});
    response.end(`<!doctype html><meta charset="utf-8"><title>Reservation test</title><h1>Duplicate, consent and opt-out protection dry run (v2)</h1><p>No WhatsApp messages will be sent.</p><button id="run">Run dry test</button><pre id="result"></pre><script>document.getElementById('run').onclick=async function(){this.disabled=true;try{const r=await fetch('/api/campaigns/reservations/test',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({confirm:'TEST_RESERVATION_ONLY'})});document.getElementById('result').textContent=JSON.stringify(await r.json(),null,2)}catch(e){document.getElementById('result').textContent='Test request failed'}finally{this.disabled=false}};</script>`);
    return;
  }

  /* Authenticated campaign history; no bulk send endpoint exists. */
  if (request.method === 'GET' && url.pathname === '/api/campaigns/history') {
    if (!requireAuthentication(request, response, true)) return;
    await getCampaignHistory(response, url);
    return;
  }

  /* Read-only history of individual template tests. */
  if (request.method === 'GET' && url.pathname === '/api/campaigns/tests') {
    if (!requireAuthentication(request, response, true)) return;
    await getCampaignTestHistory(response);
    return;
  }

  // Read-only campaign preview; never writes contacts or sends messages.
  if (request.method === 'POST' && url.pathname === '/api/campaigns/preview') {
    if (!requireAuthentication(request,response,true)) return;
    if (request.headers['sec-fetch-site'] !== 'same-origin' ||
        !String(request.headers['content-type'] || '').startsWith('application/json')) {
      return sendJson(response,403,{success:false,error:'Same-origin JSON required.'});
    }
    try {
      const b = JSON.parse(await readRequestBody(request,16384));
      if (!Array.isArray(b.phones) || b.phones.length < 1 || b.phones.length > 100 ||
          b.phones.some(p => typeof p !== 'string' || !/^[1-9][0-9]{9,14}$/.test(p))) {
        return sendJson(response,400,{success:false,error:'Provide 1–100 valid international phone numbers.'});
      }
      const phones = [...new Set(b.phones)];
      const eligiblePhones = [];
      for (const phone of phones) {
        const c = await getCampaignConsent(phone);
        if (c.consentAttested && !c.optedOut) eligiblePhones.push(phone);
      }
      const eligible = eligiblePhones.length;
      const gate = await campaignSafetyStatus();
      return sendJson(response,200,{success:true,unique:phones.length,duplicates:b.phones.length-phones.length,eligible,eligiblePhones,held:phones.length-eligible,pilotLimit:5,locked:gate.locked,messagesSent:0});
    } catch (_) { return sendJson(response,503,{success:false,error:'Preview unavailable; sending remains blocked.'}); }
  }
  // Create a draft only. The database atomically rechecks consent and duplicates.
  if (request.method === 'POST' && url.pathname === '/api/campaigns/drafts') {
    if (!requireAuthentication(request,response,true)) return;
    if (request.headers['sec-fetch-site'] !== 'same-origin' ||
        !String(request.headers['content-type'] || '').startsWith('application/json')) {
      return sendJson(response,403,{success:false,error:'Same-origin JSON required.'});
    }
    try {
      const b = JSON.parse(await readRequestBody(request,4096));
      const name = typeof b.name === 'string' ? b.name.trim() : '';
      if (b.confirm !== 'CREATE_DRAFT_NO_SEND' || !name || name.length > 80 ||
          /[<>\r\n]/.test(name) || !Array.isArray(b.phones) || b.phones.length < 1 ||
          b.phones.length > 5 || new Set(b.phones).size !== b.phones.length ||
          b.phones.some(p => typeof p !== 'string' || !/^[1-9][0-9]{9,14}$/.test(p))) {
        return sendJson(response,400,{success:false,error:'Confirm a named draft with one to five distinct valid contacts.'});
      }
      if (!supabase) return sendJson(response,503,{success:false,error:'Draft database unavailable.'});
      if (!Array.isArray(b.greetings) || b.greetings.length!==b.phones.length || !b.greetings.every(validPilotGreeting))
        return sendJson(response,400,{success:false,error:'Refresh the campaign page and provide one valid greeting per recipient.'});
      const {data,error} = await supabase.rpc('pc_prepare_named_pilot_draft',{p_name:name,p_phones:b.phones,p_greetings:b.greetings});
      if (error || typeof data !== 'string') return sendJson(response,409,{success:false,error:'Draft not confirmed. Check consent, existing campaign records and campaign history before retrying.'});
      return sendJson(response,201,{success:true,campaignId:data,recipients:b.phones.length,status:'draft',messagesSent:0,bulkSending:'locked'});
    } catch (_) { return sendJson(response,503,{success:false,error:'Draft outcome not confirmed. Check campaign history before retrying.'}); }
  }
  // Explicit approval and individual send controls. Disabled until both release gates open.
  if (request.method === 'POST' && ['/api/campaigns/approve','/api/campaigns/send-one'].includes(url.pathname)) {
    if (!requireAuthentication(request,response,true)) return;
    if (request.headers['sec-fetch-site'] !== 'same-origin' ||
        !String(request.headers['content-type'] || '').startsWith('application/json')) {
      return sendJson(response,403,{success:false,error:'Same-origin JSON required.'});
    }
    if (process.env.PC_PILOT_ENABLED !== 'true' || !WA_TOKEN || !PHONE_NUMBER_ID ||
        !supabase || (await campaignSafetyStatus()).locked) {
      return sendJson(response,503,{success:false,error:'Pilot release is locked.'});
    }
    try {
      const b=JSON.parse(await readRequestBody(request,4096));
      if (typeof b.campaignId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(b.campaignId))
        return sendJson(response,400,{success:false,error:'Invalid campaign.'});
      if (url.pathname === '/api/campaigns/approve') {
        if (b.confirm !== 'APPROVE_EXACT_PILOT' || !Array.isArray(b.phones) ||
            b.phones.length<1 || b.phones.length>5 || new Set(b.phones).size!==b.phones.length ||
            b.phones.some(p=>typeof p!=='string'||!/^[1-9][0-9]{9,14}$/.test(p)))
          return sendJson(response,400,{success:false,error:'Explicit approval of exact recipients required.'});
        if (!pilotScopeMatches(b.campaignId,b.phones)) return sendJson(response,403,{success:false,error:'Only the authorised self-test may be approved.'});
        const {data,error}=await supabase.rpc('pc_approve_pilot',{p_campaign:b.campaignId,p_phones:b.phones});
        if(error || data!==true) return sendJson(response,409,{success:false,error:'Approval not confirmed. Check campaign history and consent.'});
        return sendJson(response,200,{success:true,status:'running',messagesSent:0});
      }
      if (b.confirm !== 'SEND_ONE_APPROVED_RECIPIENT' || typeof b.phone!=='string' || !/^[1-9][0-9]{9,14}$/.test(b.phone))
        return sendJson(response,400,{success:false,error:'Explicit confirmation of one recipient required.'});
      if (!pilotScopeMatches(b.campaignId,[b.phone])) return sendJson(response,403,{success:false,error:'Only the authorised self-test recipient may be sent.'});
      const result=await attemptPilotRecipient(b.campaignId,b.phone);
      return sendJson(response,result.status==='accepted'?200:409,{success:result.status==='accepted',...result,
        note:result.status==='accepted'?'Accepted by Meta; wait for confirmed delivery.':'Attempt not confirmed as accepted. Inspect history; do not retry uncertain outcomes.'});
    } catch (_) {
      return sendJson(response,503,{success:false,error:'Outcome not confirmed. Check campaign history; do not retry an uncertain attempt.'});
    }
  }
  if (request.method === 'GET' && url.pathname === '/api/campaigns/safety') {
    if (!requireAuthentication(request,response,true)) return;
    const gate=await campaignSafetyStatus();
    const pilotEnabled=process.env.PC_PILOT_ENABLED==='true' && Boolean(WA_TOKEN && PHONE_NUMBER_ID && supabase) && !gate.locked && pilotScopeMatches(url.searchParams.get('campaign_id'),[process.env.PC_PILOT_PHONE]);
    return sendJson(response,200,{success:true,...gate,pilotEnabled,bulkSending:'locked'});
  }

  /* Legacy test sending is disabled; use the audited pilot workflow. */
  if (request.method === 'POST' && url.pathname === '/api/campaigns/test') {
    if (!requireAuthentication(request, response, true)) return;
    return sendJson(response, 410, {success:false,error:'Legacy test sending is disabled. Use the approved pilot workflow with duplicate protection.'});
  }

  /* Inbox message API */

  if (
    request.method === 'GET' &&
    url.pathname === '/api/inbox/messages'
  ) {
    if (!requireAuthentication(request, response, true)) {
      return;
    }

    await getInboxMessages(response, url);
    return;
  }

  /* Save or edit patient name */

  if (
    request.method === 'POST' &&
    url.pathname === '/api/inbox/patient-name'
  ) {
    if (!requireAuthentication(request, response, true)) {
      return;
    }

    await updatePatientName(request, response);
    return;
  }

  /* Mark conversation read or unread */

  if (
    request.method === 'POST' &&
    url.pathname === '/api/inbox/read'
  ) {
    if (!requireAuthentication(request, response, true)) {
      return;
    }

    await markConversationRead(request, response);
    return;
  }

  /* Secure media preview/download */

  if (
    request.method === 'GET' &&
    url.pathname === '/api/inbox/media-file'
  ) {
    if (!requireAuthentication(request, response, true)) return;
    await proxyWhatsAppMedia(
      request,
      response,
      url.searchParams.get('mediaId'),
      url.searchParams.get('download') === '1'
    );
    return;
  }

  /* Upload and send attachment */

  if (
    request.method === 'POST' &&
    url.pathname === '/api/inbox/media'
  ) {
    if (!requireAuthentication(request, response, true)) {
      return;
    }

    await handleInboxMedia(request, response);
    return;
  }

  /* WhatsApp quoted reply API */
  if (
    request.method === 'POST' &&
    url.pathname === '/api/inbox/reply-quoted'
  ) {
    if (!requireAuthentication(request, response, true)) return;
    await handleInboxQuotedReply(request, response);
    return;
  }

  /* Inbox reply API */

  if (
    request.method === 'POST' &&
    url.pathname === '/api/inbox/reply'
  ) {
    if (!requireAuthentication(request, response, true)) {
      return;
    }

    await handleInboxReply(request, response);
    return;
  }

  /* Privacy page */

  if (
    request.method === 'GET' &&
    url.pathname === '/privacy.html'
  ) {
    const filePath = path.join(__dirname, 'privacy.html');

    if (fs.existsSync(filePath)) {
      response.writeHead(200, {
        'Content-Type': 'text/html'
      });

      response.end(fs.readFileSync(filePath));
    } else {
      response.writeHead(404);
      response.end('Not found');
    }

    return;
  }

  /* Meta webhook verification or home page */

  if (request.method === 'GET') {
    const mode = url.searchParams.get('hub.mode');
    const token = url.searchParams.get('hub.verify_token');
    const challenge = url.searchParams.get('hub.challenge');

    if (
      mode === 'subscribe' &&
      token === VERIFY_TOKEN
    ) {
      console.log('Webhook verified successfully.');

      response.writeHead(200);
      response.end(challenge);
    } else {
      response.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8'
      });

      response.end(
        '<h1>Dr Mina Review Assistant is running!</h1>' +
        '<p><a href="/inbox">Open secure inbox</a></p>'
      );
    }

    return;
  }

  /* Receive WhatsApp webhook messages only */

  if (request.method === 'POST' && url.pathname === '/') {
    if (!META_APP_SECRET) {
      console.error('Webhook rejected: META_APP_SECRET not configured.');
      sendJson(response, 503, { success: false, error: 'Webhook unavailable.' });
      return;
    }
    let rawBody;
    try {
      rawBody = await readWebhookBytes(request);
    } catch (_) {
      if (!response.destroyed) sendJson(response, 400, { success: false, error: 'Invalid webhook body.' });
      return;
    }
    if (!verifyMetaSignature(rawBody, request.headers['x-hub-signature-256'])) {
      console.warn('Webhook rejected: missing or invalid Meta signature.');
      sendJson(response, 403, { success: false, error: 'Invalid webhook signature.' });
      return;
    }
    try {
      const data = JSON.parse(rawBody.toString('utf8'));

      for (const entry of (data.entry || [])) {
      for (const change of (entry.changes || [])) {
      const webhookValue = change.value;

      const statuses = webhookValue?.statuses || [];
      if (statuses.length) {
        await updateWhatsAppStatuses(statuses);
        await updateCampaignDeliveryStatuses(statuses);
      }

      for (const message of (webhookValue?.messages || [])) {

      const incomingMedia = getIncomingMediaPayload(message);

      if (message && incomingMedia) {
        const from = message.from;
        const encodedMedia = encodeMediaMessage(incomingMedia);

        console.log(
          `Incoming ${message.type} from ${from}: ${incomingMedia.filename}`
        );

        await saveMessageToSupabase({
          phone: from,
          direction: 'incoming',
          message: encodedMedia,
          status: 'received',
          replied: false,
          whatsappMessageId: message.id || null,
          isRead: false
        });

        const captionText = incomingMedia.caption
          ? `\nCaption: ${incomingMedia.caption}`
          : '';

        await forwardIncomingMessage(
          from,
          `[Incoming ${message.type}] ${incomingMedia.filename}${captionText}`
        );
      }

      else if (message && message.type === 'text') {
        const from = message.from;
        const text = message.text.body.trim();
        if (isOptOutCommand(text)) {
          try {
            await recordContactOptOut(from, 'Incoming WhatsApp unsubscribe command', 'WhatsApp webhook');
          } catch (_) {
            // Ask Meta to retry rather than acknowledging an unrecorded opt-out.
            sendJson(response, 503, {success:false,error:'Opt-out persistence unavailable.'});
            return;
          }
          awaitingComplaint = loadComplaints();
          delete awaitingComplaint[from];
          saveComplaints(awaitingComplaint);
          await saveMessageToSupabase({phone:from,direction:'incoming',message:text,
            status:'opted_out',whatsappMessageId:message.id || null,isRead:false});
          continue;
        }
        const rating = Number(text);

        console.log(`Message from ${from}: ${text}`);

        await saveMessageToSupabase({
          phone: from,
          direction: 'incoming',
          message: text,
          rating:
            Number.isInteger(rating) &&
            rating >= 1 &&
            rating <= 5
              ? rating
              : null,
          status: 'received',
          replied: false,
          whatsappMessageId: message.id || null
        });

        // Opted-out contacts remain in the inbox but do not enter review automation.
        if (await isContactOptedOut(from)) {
          continue;
        }

        await forwardIncomingMessage(from, text);

        awaitingComplaint = loadComplaints();

        /* Written feedback after rating 1â€“3 */

        if (awaitingComplaint[from]) {
          const originalRating = awaitingComplaint[from];

          await saveMessageToSupabase({
            phone: from,
            direction: 'incoming',
            message: text,
            rating: originalRating,
            status: 'negative_feedback',
            complaint: text,
            replied: false,
            whatsappMessageId: message.id || null
          });

          await logToSheet(
            from,
            originalRating,
            text,
            'NEGATIVE FEEDBACK'
          );

          await sendPatientReplyWithCopy(
            from,
            MSG_FEEDBACK_THANK_YOU,
            `Written feedback received following a rating of ${originalRating}/5. Final acknowledgement sent.`,
            {
              rating: originalRating,
              status: 'feedback_acknowledged',
              complaint: text
            }
          );

          delete awaitingComplaint[from];
          saveComplaints(awaitingComplaint);

          console.log(
            `Feedback process completed for ${from}`
          );
        }

        /* Rating from 1 to 5 */

        else if (
          Number.isInteger(rating) &&
          rating >= 1 &&
          rating <= 5
        ) {
          if (rating <= 3) {
            await sendPatientReplyWithCopy(
              from,
              MSG_NEGATIVE,
              `Negative rating received: ${rating}/5. The patient was asked to explain the experience.`,
              {
                rating,
                status: 'awaiting_feedback',
                googleReviewSent: true
              }
            );

            awaitingComplaint[from] = rating;
            saveComplaints(awaitingComplaint);

            await logToSheet(
              from,
              rating,
              'Awaiting written feedback...',
              'NEGATIVE'
            );

            console.log(
              `Rating ${rating}/5 received from ${from}; awaiting written feedback`
            );
          } else {
            await sendPatientReplyWithCopy(
              from,
              MSG_POSITIVE,
              `Positive rating received: ${rating}/5. The Google review link was sent.`,
              {
                rating,
                status: 'google_review_sent',
                googleReviewSent: true
              }
            );

            await logToSheet(
              from,
              rating,
              '',
              'POSITIVE'
            );

            console.log(
              `Positive rating ${rating}/5 received from ${from}`
            );
          }
        }

        /* Any other message */

        else {
          console.log(
            `General message received and copied from ${from}`
          );
        }
      }

      } // end incoming messages
      } // end changes
      } // end entries
      response.writeHead(200);
      response.end('OK');
    } catch (error) {
      console.error(
        'Message-processing error:',
        error.message
      );

      response.writeHead(200);
      response.end('OK');
    }

    return;
  }

  response.writeHead(404, {
    'Content-Type': 'text/plain; charset=utf-8'
  });
  response.end('Not found');
});

/* =========================================================
   START SERVER
========================================================= */

const PORT = process.env.PORT || 3000;

server.listen(PORT, () => {
  console.log(
    `Dr Mina Review Assistant running on port ${PORT}`
  );

  if (supabase) {
    console.log('Supabase database connected.');
  } else {
    console.error('Supabase database is not connected.');
  }

  if (!INBOX_USERNAME || !INBOX_PASSWORD) {
    console.error(
      'Inbox login is not configured. Add INBOX_USERNAME and INBOX_PASSWORD in Render.'
    );
  }
});


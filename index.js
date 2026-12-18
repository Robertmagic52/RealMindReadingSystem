const express = require('express');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const mongoose = require('mongoose');

const app = express();

// 15mb limit supports base64 images plus standard JSON requests
app.use(express.json({ limit: '15mb' }));

// Built-in CORS & Safari Cache-Control headers
app.use((req, res, next) => {
  res.set({
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
    'Pragma': 'no-cache',
    'Expires': '0'
  });
  if (req.method === 'OPTIONS') {
    return res.sendStatus(200);
  }
  next();
});

// ==================================================
// 0. MONGODB ATLAS CONNECTION & SCHEMAS
// ==================================================
const MONGO_URI = process.env.MONGO_URI;

if (!MONGO_URI) {
  console.warn('WARNING: MONGO_URI environment variable is not set! Falling back to local JSON files.');
} else {
  mongoose.connect(MONGO_URI)
    .then(() => console.log('Connected to MongoDB Atlas'))
    .catch(err => console.error('MongoDB connection error:', err));
}

const isDbConnected = () => mongoose.connection.readyState === 1;

const portalSchema = new mongoose.Schema({
  masterRedirect: String,
  columns: { type: Number, default: 2 },
  headers: [{ id: String, name: String }],
  links: [{
    id: String,
    title: String,
    url: String,
    headerId: { type: String, default: '' },
    showInMain: { type: Boolean, default: true },
    color: { type: String, default: '' }
  }]
});
const Portal = mongoose.model('Portal', portalSchema);

const settingsSchema = new mongoose.Schema({
  ntfyTopic: { type: String, default: '' },
  ntfyTitle: { type: String, default: '' },
  ntfyFields: { type: [String], default: ['phone'] },
  calcShortcutUrl: { type: String, default: '' },
  calcAutoOpen: { type: Boolean, default: true },
  calcNotesShortcutName: { type: String, default: 'Enigma Note' },
  calcForceSource: { type: String, default: 'datetime' },
  calcForceMode: { type: String, default: 'diff' },
  calcForceFixed: { type: String, default: '6417118' },
  calcForceOffset: { type: Number, default: 0 }
});
const Settings = mongoose.model('Settings', settingsSchema);

const submissionSchema = new mongoose.Schema({
  id: { type: String, index: true },
  personal_info_b64: { type: String, default: '' },
  phone_number_b64: { type: String, default: '' },
  phone: { type: String, default: '' },
  device_name: { type: String, default: '' },
  calendar: { type: String, default: '' },
  cellular_plan: { type: String, default: '' },
  notes: { type: String, default: '' },
  messages: { type: String, default: '' },
  hotspot: { type: String, default: '' },
  location: { type: String, default: '' },
  safari: { type: String, default: '' },
  timestamp: { type: Number, index: true }
});
const Submission = mongoose.model('Submission', submissionSchema);

// strict: false allows saving any additional custom keys from Shortcuts
const summarySchema = new mongoose.Schema({
  id: { type: String, index: true },
  submissionId: { type: String, default: null },
  title: { type: String, default: 'Untitled Summary' },
  text: { type: String, default: '' },

  // Stage 1: Vision & Identity Keys
  name: { type: String, default: '' },
  phone: { type: String, default: '' },
  reversePhone: { type: String, default: '' },
  dob: { type: String, default: '' },
  starSign: { type: String, default: '' },
  birthDayOfWeek: { type: String, default: '' },
  historicalEvent: { type: String, default: '' },

  // Stage 2: Mentalist Backstage Assistant Keys
  estimatedLocation: { type: String, default: '' },
  locationConfidence: { type: String, default: '' },
  locationReasoning: { type: String, default: '' },
  keyPerson: { type: String, default: '' },
  keyPersonRelationship: { type: String, default: '' },
  nuggetNamePerson: { type: String, default: '' },
  nuggetLingeringTask: { type: String, default: '' },
  nuggetLateThought: { type: String, default: '' },
  nuggetAmbientVibe: { type: String, default: '' },
  nuggetPivot: { type: String, default: '' },
  pets: { type: String, default: '' },
  extraDetails: { type: String, default: '' },

  timestamp: { type: Number, index: true }
}, { strict: false });

const Summary = mongoose.model('Summary', summarySchema);

const calcConfigSchema = new mongoose.Schema({
  key: { type: String, unique: true, default: 'default' },
  shortcutUrl: { type: String, default: '' },
  autoOpen: { type: Boolean, default: true },
  predType: { type: String, default: 'google_maps' },
  notesShortcutName: { type: String, default: 'Enigma Note' },
  forceSource: { type: String, default: 'datetime' },
  forceMode: { type: String, default: 'diff' },
  forceFixed: { type: String, default: '6417118' },
  forceOffset: { type: Number, default: 0 },
  keyRedirects: { type: mongoose.Schema.Types.Mixed, default: {} },
  updatedAt: { type: Number, default: Date.now }
});
const CalcConfig = mongoose.model('CalcConfig', calcConfigSchema);

const calcPredictionSchema = new mongoose.Schema({
  key: { type: String, unique: true, default: 'latest' },
  id: String,
  type: String,
  value: String,
  url: String,
  notesShortcutName: String,
  consumed: { type: Boolean, default: false },
  ts: Number
});
const CalcPrediction = mongoose.model('CalcPrediction', calcPredictionSchema);

// ==================================================
// 0.5 SETTINGS & NTFY NOTIFICATION HELPER
// ==================================================
const SETTINGS_FILE = path.join(__dirname, 'settings.json');

const NTFY_FIELD_LABELS = {
  phone: 'Phone',
  reversePhone: 'Reverse Phone',
  name: 'Name',
  dob: 'DOB',
  starSign: 'Star Sign',
  birthDayOfWeek: 'Birth Day',
  historicalEvent: 'Historical Event',
  estimatedLocation: 'Location',
  keyPerson: 'Key Person',
  pets: 'Pets',
  extraDetails: 'Extra Details',
  text: 'Summary'
};

function normalizeSettings(raw = {}) {
  return {
    ntfyTopic: String(raw.ntfyTopic || '').trim(),
    ntfyTitle: String(raw.ntfyTitle || '').trim(),
    ntfyFields: Array.isArray(raw.ntfyFields) ? raw.ntfyFields.map(String) : ['phone']
  };
}

function getLocalSettings() {
  if (!fs.existsSync(SETTINGS_FILE)) {
    const defaults = normalizeSettings();
    fs.writeFileSync(SETTINGS_FILE, JSON.stringify(defaults, null, 2));
    return defaults;
  }
  try {
    return normalizeSettings(JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')));
  } catch (err) {
    return normalizeSettings();
  }
}

function saveLocalSettings(settings) {
  fs.writeFileSync(SETTINGS_FILE, JSON.stringify(normalizeSettings(settings), null, 2));
}

async function getSettings() {
  if (isDbConnected()) {
    let doc = await Settings.findOne().lean();
    if (!doc) {
      doc = await Settings.create(normalizeSettings());
    }
    return normalizeSettings(doc);
  }
  return getLocalSettings();
}

function resolveNtfyUrl(topicOrUrl) {
  const val = String(topicOrUrl || '').trim();
  if (!val) return '';
  if (/^https?:\/\//i.test(val)) return val;
  return `https://ntfy.sh/${val.replace(/^\/+/, '')}`;
}

function isPresentValue(val) {
  const s = String(val ?? '').trim();
  return s !== '' && s.toLowerCase() !== 'not found';
}

function resolveNtfyTitle(settings, entry = {}, isUpdate = false) {
  const custom = String(settings.ntfyTitle || '').trim();
  if (custom) {
    return custom
      .replace(/\{\{name\}\}/gi, isPresentValue(entry.name) ? String(entry.name).trim() : '')
      .replace(/\{\{phone\}\}/gi, isPresentValue(entry.phone) ? String(entry.phone).trim() : '')
      .trim() || 'Stage Cue';
  }
  if (isPresentValue(entry.name)) {
    return isUpdate ? `${String(entry.name).trim()} (Updated)` : String(entry.name).trim();
  }
  return isUpdate ? 'Updated Stage Cue' : 'New Stage Cue';
}

function buildNtfyBody(entry = {}, fields = ['phone']) {
  const selected = Array.isArray(fields) ? fields : ['phone'];
  if (selected.length === 0) return '';

  if (selected.length === 1) {
    const val = entry[selected[0]];
    return isPresentValue(val) ? String(val).trim() : '';
  }

  const lines = [];
  for (const field of selected) {
    const val = entry[field];
    if (!isPresentValue(val)) continue;
    const cleanVal = String(val).trim();
    if (field === 'text') {
      lines.push(cleanVal);
    } else {
      lines.push(`${NTFY_FIELD_LABELS[field] || field}: ${cleanVal}`);
    }
  }
  return lines.join('\n');
}

async function sendSummaryToNtfy(entry, { settings: preloadedSettings, isUpdate = false, tags = 'iphone' } = {}) {
  try {
    const settings = preloadedSettings || await getSettings();
    const ntfyUrl = resolveNtfyUrl(settings.ntfyTopic);
    if (!ntfyUrl) return;

    const body = buildNtfyBody(entry, settings.ntfyFields);
    if (!body) return;

    const title = resolveNtfyTitle(settings, entry, isUpdate);

    const res = await fetch(ntfyUrl, {
      method: 'POST',
      headers: {
        'Title': title,
        'Tags': String(tags)
      },
      body
    });
    if (!res.ok) {
      console.error('ntfy notification failed:', res.status, await res.text());
    }
  } catch (err) {
    console.error('ntfy notification error:', err);
  }
}

// ==================================================
// 1. KEEP-ALIVE HEALTH ROUTE
// ==================================================
app.get('/health', (req, res) => {
  res.status(200).send('OK');
});

// ==================================================
// 2. SCREENSHOT & TELEMETRY RECEIVER ROUTES
// ==================================================
const SUBMISSIONS_FILE = path.join(__dirname, 'submissions.json');

function getLocalSubmissions() {
  if (!fs.existsSync(SUBMISSIONS_FILE)) {
    fs.writeFileSync(SUBMISSIONS_FILE, JSON.stringify([], null, 2));
    return [];
  }
  try {
    return JSON.parse(fs.readFileSync(SUBMISSIONS_FILE, 'utf8'));
  } catch (err) {
    return [];
  }
}

function saveLocalSubmissions(subs) {
  fs.writeFileSync(SUBMISSIONS_FILE, JSON.stringify(subs, null, 2));
}

async function getSubmissions() {
  if (isDbConnected()) {
    return await Submission.find().sort({ timestamp: -1 }).lean();
  }
  return getLocalSubmissions();
}

app.post('/api/submit', async (req, res) => {
  try {
    const {
      personal_info_b64 = '',
      phone_number_b64 = '',
      phone = '',
      device_name = '',
      calendar = '',
      cellular_plan = '',
      notes = '',
      messages = '',
      hotspot = '',
      hsPass = '',
      location = '',
      safari = ''
    } = req.body || {};

    const resolvedHotspot = hotspot || hsPass || '';

    const newEntry = {
      id: Date.now().toString(),
      personal_info_b64,
      phone_number_b64,
      phone,
      device_name,
      calendar,
      cellular_plan,
      notes,
      messages,
      hotspot: resolvedHotspot,
      location,
      safari,
      timestamp: Date.now()
    };

    if (isDbConnected()) {
      await Submission.create(newEntry);
    } else {
      const submissions = getLocalSubmissions();
      submissions.unshift(newEntry);
      saveLocalSubmissions(submissions);
    }

    return res.status(200).json({ success: true, message: 'Stored!', id: newEntry.id });
  } catch (error) {
    console.error('Error in /api/submit:', error);
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

app.get('/api/submissions', async (req, res) => {
  try {
    const submissions = await getSubmissions();
    return res.status(200).json({ success: true, submissions });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

app.get('/api/latest', async (req, res) => {
  try {
    const submissions = await getSubmissions();
    if (submissions.length === 0) {
      return res.status(404).json({ success: false, error: 'No data yet' });
    }
    return res.status(200).json({ success: true, ...submissions[0] });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// ==================================================
// 3. AI SUMMARY HISTORY ROUTES (INDIVIDUAL KEYS + FULL TEXT)
// ==================================================
const SUMMARIES_FILE = path.join(__dirname, 'summaries.json');

function getLocalSummaries() {
  if (!fs.existsSync(SUMMARIES_FILE)) {
    fs.writeFileSync(SUMMARIES_FILE, JSON.stringify([], null, 2));
    return [];
  }
  try {
    return JSON.parse(fs.readFileSync(SUMMARIES_FILE, 'utf8'));
  } catch (err) {
    return [];
  }
}

function saveLocalSummaries(summaries) {
  fs.writeFileSync(SUMMARIES_FILE, JSON.stringify(summaries, null, 2));
}

async function getSummaries() {
  if (isDbConnected()) {
    return await Summary.find().sort({ timestamp: -1 }).lean();
  }
  return getLocalSummaries();
}

app.post('/api/summaries/submit', async (req, res) => {
  try {
    const {
      text = '',
      fullSummary = '',
      submissionId = null,
      name = '',
      phone = '',
      reversePhone = '',
      dob = '',
      starSign = '',
      birthDayOfWeek = '',
      historicalEvent = '',
      estimatedLocation = '',
      locationConfidence = '',
      locationReasoning = '',
      keyPerson = '',
      keyPersonRelationship = '',
      nuggetNamePerson = '',
      nuggetLingeringTask = '',
      nuggetLateThought = '',
      nuggetAmbientVibe = '',
      nuggetPivot = '',
      pets = '',
      extraDetails = '',
      ...extraFields
    } = req.body || {};

    const resolvedText = (text || fullSummary || '').toString();

    // Ensure phone is strictly clean 10 digits if present
    const rawDigits = String(phone).replace(/\D/g, '');
    const cleanPhone = (rawDigits.length === 11 && rawDigits.startsWith('1'))
      ? rawDigits.slice(1)
      : (rawDigits || String(phone).trim());

    if (!resolvedText && !name && !cleanPhone) {
      return res.status(400).json({ success: false, error: 'Missing summary text or extracted fields' });
    }

    const fallbackFirstLine = resolvedText.split('\n')[0].trim();
    const hasValidName = name && name.trim() !== '' && name.trim().toLowerCase() !== 'not found';
    const title = hasValidName
      ? name.trim()
      : (fallbackFirstLine.length > 0 ? fallbackFirstLine : 'Untitled Summary');

    const timestamp = Date.now();
    const cleanSubId = submissionId ? String(submissionId).trim() : null;

    const newEntry = {
      id: timestamp.toString(),
      submissionId: cleanSubId,
      title,
      text: resolvedText,
      name,
      phone: cleanPhone,
      reversePhone: String(reversePhone).trim(),
      dob,
      starSign,
      birthDayOfWeek,
      historicalEvent,
      estimatedLocation,
      locationConfidence,
      locationReasoning,
      keyPerson,
      keyPersonRelationship,
      nuggetNamePerson,
      nuggetLingeringTask,
      nuggetLateThought,
      nuggetAmbientVibe,
      nuggetPivot,
      pets,
      extraDetails,
      ...extraFields,
      timestamp
    };

    if (isDbConnected()) {
      await Summary.create(newEntry);
    } else {
      const summaries = getLocalSummaries();
      summaries.unshift(newEntry);
      saveLocalSummaries(summaries);
    }

    // Send configured fields to ntfy topic
    sendSummaryToNtfy(newEntry);

    return res.status(200).json({ success: true, entry: newEntry });
  } catch (error) {
    console.error('Error in /api/summaries/submit:', error);
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// Edit/Update an existing AI summary entry by ID
app.patch('/api/summaries/:id', async (req, res) => {
  try {
    const targetId = String(req.params.id).trim();
    const allowedFields = [
      'text', 'name', 'phone', 'reversePhone', 'dob', 'starSign',
      'birthDayOfWeek', 'historicalEvent', 'estimatedLocation',
      'locationConfidence', 'locationReasoning', 'keyPerson',
      'keyPersonRelationship', 'nuggetNamePerson', 'nuggetLingeringTask',
      'nuggetLateThought', 'nuggetAmbientVibe', 'nuggetPivot',
      'pets', 'extraDetails'
    ];

    const updates = {};
    for (const field of allowedFields) {
      if (req.body[field] !== undefined) {
        updates[field] = String(req.body[field]).trim();
      }
    }

    // Update title if name changed
    if (updates.name !== undefined) {
      const hasValidName = updates.name !== '' && updates.name.toLowerCase() !== 'not found';
      if (hasValidName) {
        updates.title = updates.name;
      }
    }

    // Re-clean phone to 10 digits if edited
    if (updates.phone !== undefined) {
      const rawDigits = updates.phone.replace(/\D/g, '');
      const cleanPhone = (rawDigits.length === 11 && rawDigits.startsWith('1'))
        ? rawDigits.slice(1)
        : (rawDigits || updates.phone);
      updates.phone = cleanPhone;
    }

    let updatedEntry = null;
    if (isDbConnected()) {
      updatedEntry = await Summary.findOneAndUpdate(
        { id: targetId },
        { $set: updates },
        { new: true }
      ).lean();

      if (!updatedEntry) {
        return res.status(404).json({ success: false, error: 'Summary not found' });
      }
    } else {
      const summaries = getLocalSummaries();
      const idx = summaries.findIndex(s => String(s.id) === targetId);
      if (idx === -1) {
        return res.status(404).json({ success: false, error: 'Summary not found' });
      }
      summaries[idx] = { ...summaries[idx], ...updates };
      saveLocalSummaries(summaries);
      updatedEntry = summaries[idx];
    }

    // Re-notify ntfy if any selected ntfy field was updated
    const settings = await getSettings();
    const selectedFields = Array.isArray(settings.ntfyFields) ? settings.ntfyFields : ['phone'];
    if (selectedFields.some(f => updates[f] !== undefined)) {
      sendSummaryToNtfy(updatedEntry, { settings, isUpdate: true });
    }

    return res.status(200).json({ success: true, entry: updatedEntry });
  } catch (error) {
    console.error('Error updating summary:', error);
    return res.status(500).json({ success: false, error: 'Failed to update summary' });
  }
});

app.get('/api/summaries', async (req, res) => {
  try {
    const summaries = await getSummaries();
    return res.status(200).json({ success: true, summaries });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

app.get('/api/summaries/latest', async (req, res) => {
  try {
    const summaries = await getSummaries();
    if (summaries.length === 0) {
      return res.status(404).json({ success: false, error: 'No summaries yet' });
    }
    return res.status(200).json({ success: true, ...summaries[0] });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// ==================================================
// 3.5 DATA DELETION ROUTES
// ==================================================
app.post('/api/delete-item', async (req, res) => {
  try {
    const { id, submissionId } = req.body || {};

    if (isDbConnected()) {
      if (id) {
        await Summary.deleteOne({ id: String(id).trim() });
      }
      if (submissionId) {
        await Submission.deleteOne({ id: String(submissionId).trim() });
      }
    } else {
      if (id) {
        let summaries = getLocalSummaries();
        summaries = summaries.filter(s => String(s.id) !== String(id).trim());
        saveLocalSummaries(summaries);
      }
      if (submissionId) {
        let submissions = getLocalSubmissions();
        submissions = submissions.filter(s => String(s.id) !== String(submissionId).trim());
        saveLocalSubmissions(submissions);
      }
    }

    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

app.post('/api/clear-data', async (req, res) => {
  try {
    if (isDbConnected()) {
      await Promise.all([
        Submission.deleteMany({}),
        Summary.deleteMany({})
      ]);
    } else {
      saveLocalSubmissions([]);
      saveLocalSummaries([]);
    }
    return res.status(200).json({ success: true });
  } catch (error) {
    return res.status(500).json({ success: false, error: 'Server error' });
  }
});

// ==================================================
// 4. MAGIC LINKS PORTAL ROUTES (DATABASE BACKED)
// ==================================================
const PORTAL_FILE = path.join(__dirname, 'data.json');

function normalizePortalPayload(raw) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const colsNum = Number(src.columns);
  const columns = (colsNum >= 1 && colsNum <= 4) ? Math.round(colsNum) : 2;
  const headers = Array.isArray(src.headers)
    ? src.headers
        .filter(h => h && typeof h === 'object' && String(h.name || '').trim())
        .map(h => ({ id: String(h.id || ('hdr_' + Math.random().toString(36).slice(2, 7))), name: String(h.name).trim() }))
    : [];
  const validHeaderIds = new Set(headers.map(h => h.id));
  const validColors = new Set(['', 'blue', 'green', 'amber', 'red', 'purple']);
  const links = Array.isArray(src.links)
    ? src.links.map((l, idx) => ({
        id: String((l && l.id) || (idx + 1)),
        title: String((l && l.title) || '').trim() || 'Untitled',
        url: String((l && l.url) || '').trim(),
        headerId: (l && l.headerId && validHeaderIds.has(String(l.headerId))) ? String(l.headerId) : '',
        showInMain: l && l.showInMain === false ? false : true,
        color: (l && validColors.has(String(l.color || ''))) ? String(l.color || '') : ''
      }))
    : [];
  return {
    masterRedirect: String(src.masterRedirect || 'https://gooqlc.com/111z').trim() || 'https://gooqlc.com/111z',
    columns,
    headers,
    links
  };
}

function getLocalPortalData() {
  try {
    if (fs.existsSync(PORTAL_FILE)) {
      return normalizePortalPayload(JSON.parse(fs.readFileSync(PORTAL_FILE, 'utf8')));
    }
  } catch (_) {}
  return normalizePortalPayload({
    masterRedirect: 'https://gooqlc.com/111z',
    columns: 2,
    headers: [],
    links: [
      { id: '1', title: 'Google', url: 'https://google.com', headerId: '', showInMain: true },
      { id: '2', title: 'Predict and Peek', url: 'https://www.icloud.com/shortcuts/', headerId: '', showInMain: true }
    ]
  });
}

async function getPortalData() {
  if (!isDbConnected()) return getLocalPortalData();
  let data = await Portal.findOne();
  if (!data) {
    const fallback = getLocalPortalData();
    data = new Portal(fallback);
    await data.save();
  }
  return normalizePortalPayload(data.toObject ? data.toObject() : data);
}

app.get('/', (req, res) => {
  const indexFile = path.join(__dirname, 'index.html');
  if (fs.existsSync(indexFile)) res.sendFile(indexFile);
  else res.status(200).send('Server is live.');
});

app.get('/api/portal', async (req, res) => {
  try {
    const data = await getPortalData();
    res.status(200).json({
      success: true,
      masterRedirect: data.masterRedirect,
      columns: data.columns,
      headers: data.headers,
      links: data.links
    });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

app.post('/api/save', async (req, res) => {
  try {
    const body = req.body || {};
    const current = await getPortalData();
    const merged = normalizePortalPayload({
      masterRedirect: body.masterRedirect !== undefined ? body.masterRedirect : current.masterRedirect,
      columns: body.columns !== undefined ? body.columns : current.columns,
      headers: Array.isArray(body.headers) ? body.headers : current.headers,
      links: Array.isArray(body.links) ? body.links : current.links
    });
    try { fs.writeFileSync(PORTAL_FILE, JSON.stringify(merged, null, 2)); } catch (_) {}
    let savedToDb = false;
    if (isDbConnected()) {
      await Portal.findOneAndUpdate(
        {},
        {
          $set: {
            masterRedirect: merged.masterRedirect,
            columns: merged.columns,
            headers: merged.headers,
            links: merged.links
          }
        },
        { upsert: true, new: true }
      );
      savedToDb = true;
    }
    return res.status(200).json({ success: true, savedToDb, data: merged });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.all('/api/set-redirect', async (req, res) => {
  try {
    const newUrl = req.body?.url || req.query?.url;
    if (!newUrl) return res.status(400).json({ success: false, error: 'Missing url' });
    let data = await Portal.findOne();
    if (!data) {
      data = new Portal({ masterRedirect: newUrl, links: [] });
    } else {
      data.masterRedirect = newUrl;
    }
    await data.save();
    return res.status(200).json({ success: true, masterRedirect: data.masterRedirect });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

app.all('/api/update-link', async (req, res) => {
  try {
    const id = req.body?.id || req.query?.id;
    const newTitle = req.body?.title || req.query?.title;
    const newUrl = req.body?.url || req.query?.url;
    if (!id) return res.status(400).json({ success: false, error: 'Missing id' });

    let data = await Portal.findOne();
    if (!data) return res.status(404).json({ success: false, error: 'Portal data not found' });

    const links = data.links || [];
    let target = links.find(item => item.id === String(id));
    if (!target && !isNaN(Number(id)) && Number(id) >= 1 && Number(id) <= links.length) {
      target = links[Number(id) - 1];
    }

    if (!target) return res.status(404).json({ success: false, error: 'Link not found' });

    if (newTitle) target.title = newTitle;
    if (newUrl) target.url = newUrl;
    await data.save();
    return res.status(200).json({ success: true, updated: target });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==================================================
// 4.5 SETTINGS ROUTES (NTFY TOPIC, TITLE, FIELDS)
// ==================================================
app.get('/api/settings', async (req, res) => {
  try {
    const settings = await getSettings();
    return res.status(200).json({
      success: true,
      ntfyTopic: settings.ntfyTopic,
      ntfyTitle: settings.ntfyTitle,
      ntfyFields: settings.ntfyFields,
      ntfyUrl: resolveNtfyUrl(settings.ntfyTopic)
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

async function updateSettingsHandler(req, res) {
  try {
    const current = await getSettings();
    const next = normalizeSettings({
      ntfyTopic: req.body?.ntfyTopic !== undefined ? req.body.ntfyTopic : current.ntfyTopic,
      ntfyTitle: req.body?.ntfyTitle !== undefined ? req.body.ntfyTitle : current.ntfyTitle,
      ntfyFields: req.body?.ntfyFields !== undefined ? req.body.ntfyFields : current.ntfyFields
    });

    if (isDbConnected()) {
      let doc = await Settings.findOne();
      if (!doc) {
        doc = new Settings(next);
      } else {
        doc.ntfyTopic = next.ntfyTopic;
        doc.ntfyTitle = next.ntfyTitle;
        doc.ntfyFields = next.ntfyFields;
      }
      await doc.save();
    } else {
      saveLocalSettings(next);
    }
    return res.status(200).json({
      success: true,
      ntfyTopic: next.ntfyTopic,
      ntfyTitle: next.ntfyTitle,
      ntfyFields: next.ntfyFields,
      ntfyUrl: resolveNtfyUrl(next.ntfyTopic)
    });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
}

app.post('/api/settings', updateSettingsHandler);
app.patch('/api/settings', updateSettingsHandler);

app.post('/api/settings/test-ntfy', async (req, res) => {
  try {
    const current = await getSettings();
    const testSettings = normalizeSettings({
      ntfyTopic: req.body?.ntfyTopic !== undefined ? req.body.ntfyTopic : current.ntfyTopic,
      ntfyTitle: req.body?.ntfyTitle !== undefined ? req.body.ntfyTitle : current.ntfyTitle,
      ntfyFields: req.body?.ntfyFields !== undefined ? req.body.ntfyFields : current.ntfyFields
    });
    const ntfyUrl = resolveNtfyUrl(testSettings.ntfyTopic);
    if (!ntfyUrl) {
      return res.status(400).json({ success: false, error: 'No ntfy topic or URL configured' });
    }

    const sampleEntry = {
      name: 'Sarah',
      phone: '2035550194',
      reversePhone: '4910555302',
      dob: 'March 14, 1998',
      starSign: 'Pisces',
      birthDayOfWeek: 'Saturday',
      historicalEvent: 'Sample historical event',
      estimatedLocation: 'New York, NY',
      keyPerson: 'Alex',
      pets: 'Dog (Max)',
      extraDetails: 'Sample extra detail',
      text: 'Name: Sarah\nPhone: 2035550194'
    };

    const body = buildNtfyBody(sampleEntry, testSettings.ntfyFields) || 'Test notification from your Stage Cue dashboard.';
    const title = testSettings.ntfyTitle
      ? resolveNtfyTitle(testSettings, sampleEntry, false)
      : 'iControl Magic Test';

    const response = await fetch(ntfyUrl, {
      method: 'POST',
      headers: {
        'Title': title,
        'Tags': 'sparkles'
      },
      body
    });
    if (!response.ok) {
      const text = await response.text();
      return res.status(502).json({ success: false, error: `ntfy returned ${response.status}: ${text}` });
    }
    return res.status(200).json({ success: true, ntfyUrl, title, body });
  } catch (err) {
    return res.status(500).json({ success: false, error: err.message });
  }
});

// ==================================================
// 5. CALCULATOR APP CLIP & LIVE PREDICTION ROUTES
// ==================================================
const CALC_CFG_FILE = path.join(__dirname, 'calc_config.json');
let latestCalcPrediction = null;

function normalizeKeyRedirects(raw) {
  const out = {};
  const src = raw && typeof raw === 'object' ? raw : {};
  for (let d = 0; d <= 9; d++) {
    const k = String(d);
    const entry = src[k];
    if (entry && typeof entry === 'object') {
      const name = String(entry.name || '').trim();
      const url = String(entry.url || '').trim();
      if (name || url) out[k] = { name: name || url, url };
    }
  }
  return out;
}

const VALID_FORCE_SOURCES = new Set(['datetime', 'fixed', 'phone', 'reversePhone', 'dob']);
const VALID_PRED_TYPES = new Set(['google_maps', 'apple_maps', 'safari_search', 'url']);

function readLocalCalcConfig() {
  try {
    if (fs.existsSync(CALC_CFG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(CALC_CFG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        parsed.keyRedirects = normalizeKeyRedirects(parsed.keyRedirects);
        parsed.predType = VALID_PRED_TYPES.has(parsed.predType) ? parsed.predType : 'google_maps';
        return parsed;
      }
    }
  } catch (_) {}
  return {
    shortcutUrl: '',
    autoOpen: true,
    predType: 'google_maps',
    notesShortcutName: 'Enigma Note',
    forceSource: 'datetime',
    forceMode: 'diff',
    forceFixed: '6417118',
    forceOffset: 0,
    keyRedirects: {}
  };
}

async function getCalcConfig() {
  const local = readLocalCalcConfig();
  if (isDbConnected()) {
    try {
      let doc = await CalcConfig.findOne({ key: 'default' }).lean();
      if (!doc) {
        const legacy = await Settings.findOne().lean();
        if (legacy && (legacy.calcShortcutUrl || legacy.calcForceFixed || legacy.calcForceMode)) {
          doc = await CalcConfig.findOneAndUpdate(
            { key: 'default' },
            {
              $set: {
                key: 'default',
                shortcutUrl: legacy.calcShortcutUrl || local.shortcutUrl || '',
                autoOpen: typeof legacy.calcAutoOpen === 'boolean' ? legacy.calcAutoOpen : (local.autoOpen !== false),
                notesShortcutName: legacy.calcNotesShortcutName || local.notesShortcutName || 'Enigma Note',
                forceSource: VALID_FORCE_SOURCES.has(legacy.calcForceSource) ? legacy.calcForceSource : (local.forceSource || 'datetime'),
                forceMode: legacy.calcForceMode || local.forceMode || 'diff',
                forceFixed: legacy.calcForceFixed || local.forceFixed || '6417118',
                forceOffset: typeof legacy.calcForceOffset === 'number' ? legacy.calcForceOffset : (Number(local.forceOffset) || 0),
                keyRedirects: local.keyRedirects || {},
                updatedAt: Date.now()
              }
            },
            { upsert: true, new: true }
          ).lean();
        }
      }
      if (doc) {
        return {
          shortcutUrl: typeof doc.shortcutUrl === 'string' ? doc.shortcutUrl : local.shortcutUrl,
          autoOpen: typeof doc.autoOpen === 'boolean' ? doc.autoOpen : local.autoOpen,
          predType: VALID_PRED_TYPES.has(doc.predType) ? doc.predType : (local.predType || 'google_maps'),
          notesShortcutName: (typeof doc.notesShortcutName === 'string' && doc.notesShortcutName.trim())
            ? doc.notesShortcutName.trim()
            : (local.notesShortcutName || 'Enigma Note'),
          forceSource: VALID_FORCE_SOURCES.has(doc.forceSource) ? doc.forceSource : (local.forceSource || 'datetime'),
          forceMode: (doc.forceMode === 'match' || doc.forceMode === 'diff') ? doc.forceMode : (local.forceMode || 'diff'),
          forceFixed: typeof doc.forceFixed === 'string' && doc.forceFixed.trim() ? doc.forceFixed.trim() : (local.forceFixed || '6417118'),
          forceOffset: typeof doc.forceOffset === 'number' ? doc.forceOffset : (Number(local.forceOffset) || 0),
          keyRedirects: normalizeKeyRedirects(doc.keyRedirects || local.keyRedirects)
        };
      }
    } catch (err) {
      console.error('CalcConfig read error:', err);
    }
  }
  return local;
}

async function saveCalcConfig(nextCfg) {
  const clean = {
    shortcutUrl: String(nextCfg.shortcutUrl || '').trim(),
    autoOpen: nextCfg.autoOpen !== false,
    predType: VALID_PRED_TYPES.has(nextCfg.predType) ? nextCfg.predType : 'google_maps',
    notesShortcutName: String(nextCfg.notesShortcutName || '').trim() || 'Enigma Note',
    forceSource: VALID_FORCE_SOURCES.has(nextCfg.forceSource) ? nextCfg.forceSource : 'datetime',
    forceMode: nextCfg.forceMode === 'match' ? 'match' : 'diff',
    forceFixed: String(nextCfg.forceFixed || '6417118').replace(/[^\d.-]/g, '') || '6417118',
    forceOffset: isNaN(Number(nextCfg.forceOffset)) ? 0 : Math.round(Number(nextCfg.forceOffset)),
    keyRedirects: normalizeKeyRedirects(nextCfg.keyRedirects)
  };
  try { fs.writeFileSync(CALC_CFG_FILE, JSON.stringify(clean, null, 2)); } catch (_) {}
  let savedToDb = false;
  if (isDbConnected()) {
    try {
      await CalcConfig.findOneAndUpdate(
        { key: 'default' },
        { $set: { key: 'default', ...clean, updatedAt: Date.now() } },
        { upsert: true, new: true }
      );
      savedToDb = true;
    } catch (err) {
      console.error('CalcConfig save error:', err);
    }
  }
  return { ...clean, savedToDb };
}

app.get('/api/calc/config', async (req, res) => {
  try {
    const cfg = await getCalcConfig();
    res.json({ ok: true, ...cfg });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/calc/config', async (req, res) => {
  try {
    const cur = await getCalcConfig();
    const b = req.body || {};
    const saved = await saveCalcConfig({
      shortcutUrl: b.shortcutUrl !== undefined ? b.shortcutUrl : cur.shortcutUrl,
      autoOpen: typeof b.autoOpen === 'boolean' ? b.autoOpen : cur.autoOpen,
      predType: b.predType !== undefined ? b.predType : cur.predType,
      notesShortcutName: b.notesShortcutName !== undefined ? b.notesShortcutName : cur.notesShortcutName,
      forceSource: b.forceSource !== undefined ? b.forceSource : cur.forceSource,
      forceMode: b.forceMode !== undefined ? b.forceMode : cur.forceMode,
      forceFixed: b.forceFixed !== undefined ? b.forceFixed : cur.forceFixed,
      forceOffset: b.forceOffset !== undefined ? b.forceOffset : cur.forceOffset,
      keyRedirects: b.keyRedirects !== undefined ? b.keyRedirects : cur.keyRedirects
    });
    res.json({ ok: true, ...saved });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.get('/api/calc/prediction', async (req, res) => {
  if (isDbConnected()) {
    try {
      const doc = await CalcPrediction.findOne({ key: 'latest' }).lean();
      if (doc && doc.id && !doc.consumed) {
        latestCalcPrediction = {
          id: doc.id,
          type: doc.type,
          value: doc.value,
          url: doc.url,
          notesShortcutName: doc.notesShortcutName,
          consumed: false,
          ts: doc.ts
        };
      } else if (doc && doc.consumed) {
        latestCalcPrediction = null;
      }
    } catch (_) {}
  }
  const active = (latestCalcPrediction && !latestCalcPrediction.consumed) ? latestCalcPrediction : null;
  res.json({ ok: true, prediction: active });
});

app.post('/api/calc/prediction', async (req, res) => {
  const b = req.body || {};
  const type = String(b.type || 'safari_search').trim();
  const value = String(b.value || '').trim();
  const url = String(b.url || '').trim();
  const notesShortcutName = String(b.notesShortcutName || 'Enigma Note').trim() || 'Enigma Note';
  if (!value && !url) {
    return res.status(400).json({ ok: false, error: 'Missing prediction value or url' });
  }
  latestCalcPrediction = {
    id: 'pred_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
    type,
    value,
    url,
    notesShortcutName,
    consumed: false,
    ts: Date.now()
  };
  if (isDbConnected()) {
    try {
      await CalcPrediction.findOneAndUpdate(
        { key: 'latest' },
        { $set: { key: 'latest', ...latestCalcPrediction } },
        { upsert: true, new: true }
      );
    } catch (_) {}
  }
  res.json({ ok: true, prediction: latestCalcPrediction });
});

app.post('/api/calc/prediction/ack', async (req, res) => {
  const ackId = String((req.body && req.body.id) || '').trim();
  if (latestCalcPrediction && (!ackId || latestCalcPrediction.id === ackId)) {
    latestCalcPrediction.consumed = true;
    latestCalcPrediction = null;
  }
  if (isDbConnected()) {
    try {
      const filter = ackId ? { key: 'latest', id: ackId } : { key: 'latest' };
      await CalcPrediction.findOneAndUpdate(filter, { $set: { consumed: true } });
    } catch (_) {}
  }
  res.json({ ok: true });
});

app.post('/api/calc/reset', async (req, res) => {
  latestCalcPrediction = null;
  if (isDbConnected()) {
    try {
      await CalcPrediction.deleteMany({});
    } catch (_) {}
  }
  res.json({ ok: true });
});

app.get('/calc', (req, res) => {
  const calcPath = path.join(__dirname, 'calc.html');
  if (fs.existsSync(calcPath)) {
    res.sendFile(calcPath);
  } else {
    res.status(404).send('calc.html not found.');
  }
});

app.get('/notes', (req, res) => {
  const notesPath = path.join(__dirname, 'notes.html');
  if (fs.existsSync(notesPath)) {
    res.sendFile(notesPath);
  } else {
    res.status(404).send('notes.html not found.');
  }
});

app.get('/dialer', (req, res) => {
  const dialerPath = path.join(__dirname, 'dialer.html');
  if (fs.existsSync(dialerPath)) {
    res.sendFile(dialerPath);
  } else {
    res.status(404).send('dialer.html not found.');
  }
});

app.get('/aurakit.js', (req, res) => {
  const akPath = path.join(__dirname, 'aurakit.js');
  if (fs.existsSync(akPath)) {
    res.sendFile(akPath);
  } else {
    res.status(404).send('aurakit.js not found.');
  }
});

app.get('/t9words.json', (req, res) => {
  const t9Path = path.join(__dirname, 't9words.json');
  if (fs.existsSync(t9Path)) {
    res.sendFile(t9Path);
  } else {
    res.status(404).json([]);
  }
});

// ==================================================
// 6. HISTORY DASHBOARD ROUTE (PASSWORD PROTECTED)
// ==================================================
const HISTORY_PASSWORD = process.env.HISTORY_PASSWORD || 'Shinlim1';
const HISTORY_AUTH_COOKIE = 'psp_hist_auth';
const HISTORY_AUTH_TOKEN = crypto
  .createHash('sha256')
  .update('psp_history_forever_v1:' + HISTORY_PASSWORD)
  .digest('hex');

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  cookieHeader.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx > 0) {
      const k = part.slice(0, idx).trim();
      const v = part.slice(idx + 1).trim();
      out[k] = decodeURIComponent(v);
    }
  });
  return out;
}

function isHistoryAuthed(req) {
  const cookies = parseCookies(req.headers.cookie || '');
  const tok = cookies[HISTORY_AUTH_COOKIE] || '';
  if (tok.length !== HISTORY_AUTH_TOKEN.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(tok), Buffer.from(HISTORY_AUTH_TOKEN));
  } catch (_) {
    return false;
  }
}

const HISTORY_LOGIN_HTML = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1,user-scalable=no,viewport-fit=cover">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>Control Panel</title>
<style>
  *{box-sizing:border-box;-webkit-tap-highlight-color:transparent;}
  html,body{
    margin:0;padding:0;width:100%;height:100%;
    background:#090a0f;color:#e2e8f0;
    font-family:-apple-system,BlinkMacSystemFont,"SF Pro Text",system-ui,sans-serif;
    display:flex;align-items:center;justify-content:center;
  }
  .card{
    width:min(340px, 88vw);
    background:rgba(255,255,255,0.04);
    border:1px solid rgba(255,255,255,0.10);
    border-radius:18px;
    padding:26px 22px;
    box-shadow:0 20px 50px rgba(0,0,0,0.6);
  }
  h1{margin:0 0 6px;font-size:18px;font-weight:600;color:#fff;letter-spacing:-0.01em;}
  p{margin:0 0 18px;font-size:12px;color:#94a3b8;}
  input{
    width:100%;padding:12px 14px;border-radius:12px;
    background:rgba(0,0,0,0.55);border:1px solid rgba(255,255,255,0.14);
    color:#fff;font-size:16px;outline:none;font-family:inherit;
    transition:border-color .15s ease;
  }
  input:focus{border-color:rgba(255,255,255,0.4);}
  button{
    width:100%;margin-top:12px;padding:12px 14px;border-radius:12px;border:0;
    background:#fff;color:#090a0f;font-size:15px;font-weight:600;cursor:pointer;
    font-family:inherit;transition:opacity .15s ease;
  }
  button:active{opacity:0.82;}
  .err{margin-top:10px;font-size:12px;color:#f87171;min-height:16px;text-align:center;}
</style>
</head>
<body>
  <form class="card" id="loginForm" autocomplete="off">
    <h1>Control Panel</h1>
    <p>Enter password to unlock this device.</p>
    <input type="password" id="pw" placeholder="Password" autocomplete="current-password" autofocus required>
    <button type="submit" id="submitBtn">Unlock</button>
    <div class="err" id="err"></div>
  </form>
  <script>
    const form = document.getElementById('loginForm');
    const pw = document.getElementById('pw');
    const err = document.getElementById('err');
    const btn = document.getElementById('submitBtn');
    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      err.textContent = '';
      btn.disabled = true;
      btn.textContent = 'Unlocking...';
      try {
        const r = await fetch('/api/history/auth', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'same-origin',
          body: JSON.stringify({ password: pw.value })
        });
        const d = await r.json().catch(() => ({}));
        if (r.ok && d.ok) {
          window.location.replace('/history');
          return;
        }
        err.textContent = d.error || 'Incorrect password';
        pw.value = '';
        pw.focus();
      } catch (_) {
        err.textContent = 'Connection error. Try again.';
      }
      btn.disabled = false;
      btn.textContent = 'Unlock';
    });
  </script>
</body>
</html>`;

app.post('/api/history/auth', (req, res) => {
  const submitted = String((req.body && req.body.password) || '');
  const a = Buffer.from(submitted);
  const b = Buffer.from(HISTORY_PASSWORD);
  const ok = a.length === b.length && crypto.timingSafeEqual(a, b);
  if (!ok) {
    return res.status(401).json({ ok: false, error: 'Incorrect password' });
  }
  const isHttps = req.secure || String(req.headers['x-forwarded-proto'] || '').includes('https');
  const cookieParts = [
    `${HISTORY_AUTH_COOKIE}=${encodeURIComponent(HISTORY_AUTH_TOKEN)}`,
    'Path=/',
    'Max-Age=315360000',
    'HttpOnly',
    'SameSite=Lax'
  ];
  if (isHttps) cookieParts.push('Secure');
  res.setHeader('Set-Cookie', cookieParts.join('; '));
  return res.json({ ok: true });
});

app.get('/history', (req, res) => {
  if (!isHistoryAuthed(req)) {
    return res.status(200).type('html').send(HISTORY_LOGIN_HTML);
  }
  const historyHtmlPath = path.join(__dirname, 'history.html');
  if (fs.existsSync(historyHtmlPath)) {
    res.sendFile(historyHtmlPath);
  } else {
    res.status(404).send('Please create history.html in your GitHub repo.');
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Combined server running on port ${PORT}`);
});

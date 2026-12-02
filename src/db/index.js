const fs = require('fs');
const path = require('path');
const bcrypt = require('bcryptjs');
const admin = require('firebase-admin');
const { FirestoreStore } = require('./firestoreStore');
const { LocalStore } = require('./localStore');

let storeInstance = null;
let firestoreInstance = null;
let firebaseBucket = null;
let initPromise = null;
let firebaseStatus = {
  mode: 'uninitialized',
  projectId: null,
  storageBucket: null,
  storageMode: 'local_private',
  isVercel: Boolean(process.env.VERCEL),
  message: ''
};

function loadFirebaseCredential() {
  // 1. Base64-encoded service account JSON (ideal for Vercel)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_BASE64) {
    try {
      const decoded = Buffer.from(process.env.FIREBASE_SERVICE_ACCOUNT_BASE64.trim(), 'base64').toString('utf8');
      const parsed = JSON.parse(decoded);
      return { serviceAccount: parsed, source: 'FIREBASE_SERVICE_ACCOUNT_BASE64' };
    } catch (err) {
      throw new Error(`متغير FIREBASE_SERVICE_ACCOUNT_BASE64 غير صالح: ${err.message}`);
    }
  }

  // 2. Inline JSON env var (Vercel / Render / Railway)
  if (process.env.FIREBASE_SERVICE_ACCOUNT_JSON) {
    try {
      const parsed = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_JSON);
      if (parsed.private_key) {
        parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
      }
      return { serviceAccount: parsed, source: 'FIREBASE_SERVICE_ACCOUNT_JSON' };
    } catch (err) {
      throw new Error(`متغير FIREBASE_SERVICE_ACCOUNT_JSON غير صالح: ${err.message}`);
    }
  }

  // 3. Three individual env vars (easiest to paste in Vercel Dashboard)
  if (process.env.FIREBASE_PROJECT_ID && process.env.FIREBASE_CLIENT_EMAIL && process.env.FIREBASE_PRIVATE_KEY) {
    return {
      serviceAccount: {
        project_id: process.env.FIREBASE_PROJECT_ID.trim(),
        client_email: process.env.FIREBASE_CLIENT_EMAIL.trim(),
        private_key: process.env.FIREBASE_PRIVATE_KEY.replace(/\\n/g, '\n')
      },
      source: 'FIREBASE_ENV_VARS'
    };
  }

  // 4. Local file (default: ./serviceAccountKey.json)
  const configuredPath = process.env.FIREBASE_SERVICE_ACCOUNT_PATH || './serviceAccountKey.json';
  const resolvedPath = path.isAbsolute(configuredPath)
    ? configuredPath
    : path.resolve(process.cwd(), configuredPath);

  if (fs.existsSync(resolvedPath)) {
    const raw = fs.readFileSync(resolvedPath, 'utf8');
    const parsed = JSON.parse(raw);
    return { serviceAccount: parsed, source: path.basename(resolvedPath) };
  }

  return null;
}

async function _doInitDatabase() {
  const credInfo = loadFirebaseCredential();

  if (credInfo) {
    const { serviceAccount, source } = credInfo;
    const projectId = serviceAccount.project_id || process.env.FIREBASE_PROJECT_ID;
    const storageBucket = (process.env.FIREBASE_STORAGE_BUCKET || '').trim() || undefined;

    if (!admin.apps.length) {
      admin.initializeApp({
        credential: admin.credential.cert(serviceAccount),
        ...(storageBucket ? { storageBucket } : {})
      });
    }

    firestoreInstance = admin.firestore();
    try {
      firestoreInstance.settings({ ignoreUndefinedProperties: true });
    } catch {
      // settings() may already have been called on warm serverless container
    }

    if (storageBucket) {
      firebaseBucket = admin.storage().bucket(storageBucket);
    }

    storeInstance = new FirestoreStore(firestoreInstance, projectId);
    firebaseStatus = {
      mode: 'firebase',
      projectId,
      storageBucket: storageBucket || null,
      storageMode: storageBucket ? 'firebase_storage' : 'firestore_blob',
      source,
      isVercel: Boolean(process.env.VERCEL),
      message: storageBucket
        ? `متصل بـ Firebase Cloud Firestore + Firebase Storage (المشروع: ${projectId})`
        : `متصل بـ Firebase Cloud Firestore (المشروع: ${projectId}) — يتم حفظ ملفات الكتب الرسمية مباشرة داخل Firestore بأمان.`
    };
    console.log(`[Firebase] Connected to Cloud Firestore (Project: ${projectId}, Source: ${source})`);
  } else {
    if (process.env.VERCEL) {
      throw new Error(
        'لم يتم ضبط متغيرات Firebase في Vercel بعد! يرجى إضافة FIREBASE_PROJECT_ID و FIREBASE_CLIENT_EMAIL و FIREBASE_PRIVATE_KEY (أو FIREBASE_SERVICE_ACCOUNT_JSON) في إعدادات المشروع على Vercel ثم إعادة النشر.'
      );
    }

    const localDbPath = path.resolve(process.cwd(), 'storage', 'local-firestore-preview.json');
    storeInstance = new LocalStore(localDbPath);
    firebaseStatus = {
      mode: 'local_preview',
      projectId: null,
      storageBucket: null,
      storageMode: 'local_private',
      source: null,
      isVercel: false,
      message: 'الوضع التجريبي المحلي مفعّل مؤقتاً — ضع ملف serviceAccountKey.json (أو متغيرات البيئة على Vercel) للاتصال الفوري بـ Firebase Cloud Firestore.'
    };
    console.log('[Firebase] serviceAccountKey.json not found — running in local Firestore-compatible preview mode.');
  }

  await seedDefaultAdmin(storeInstance);
  return storeInstance;
}

function initDatabase() {
  if (storeInstance) return Promise.resolve(storeInstance);
  if (!initPromise) {
    initPromise = _doInitDatabase().catch((err) => {
      initPromise = null;
      throw err;
    });
  }
  return initPromise;
}

async function seedDefaultAdmin(store) {
  const users = await store.listUsers();
  const hasAdmin = users.some((u) => u.role === 'admin');
  if (!hasAdmin) {
    const email = (process.env.DEFAULT_ADMIN_EMAIL || 'admin@portal.local').trim().toLowerCase();
    const password = process.env.DEFAULT_ADMIN_PASSWORD || 'Admin@12345';
    const fullName = process.env.DEFAULT_ADMIN_NAME || 'مدير النظام';
    const password_hash = await bcrypt.hash(password, 10);

    await store.createUser({
      full_name: fullName,
      email,
      phone: '',
      department_note: 'الإدارة العامة',
      password_hash,
      role: 'admin',
      status: 'approved',
      group_ids: []
    });
    console.log(`[Auth] Default Admin account created: ${email}`);
  }
}

function getStore() {
  if (!storeInstance) {
    throw new Error('Database not initialized yet. Call initDatabase() first.');
  }
  return storeInstance;
}

function getFirestoreDb() {
  return firestoreInstance;
}

function getFirebaseBucket() {
  return firebaseBucket;
}

function getFirebaseStatus() {
  return { ...firebaseStatus };
}

module.exports = {
  initDatabase,
  getStore,
  getFirestoreDb,
  getFirebaseBucket,
  getFirebaseStatus
};

# بوابة التبليغات والكتب الرسمية (Firebase + Vercel)

منصة تبليغات رسمية خاصة بعزل تام بين المشتركين (لا يعلم أي مشترك بوجود أو بيانات مشترك آخر — الأدمن فقط يعرفهم)، مع إمكانية رفع وتنزيل الكتب الرسمية وإرسال إشعارات بريدية فردية لكل مشترك.

---

## خطوات النشر السحابي الكامل: Firebase ← GitHub ← Vercel (بدون الحاجة لمفتاح JSON!)

### الخطوة 1: تجهيز Firebase (مشروع `tablegat`)
1. **تفعيل حساب الخادم السري في Authentication:**
   - افتح **Firebase Console ← Build ← Authentication ← Get started**.
   - من تبويب **Sign-in method** فعّل **Email/Password** ثم اضغط **Save**.
   - من تبويب **Users** اضغط **Add user** وأنشئ حساباً واحداً خاصاً بالخادم فقط:
     - **Email:** `backend@tablegat.internal`
     - **Password:** اختر كلمة مرور قوية واحفظها لاستخدامها في Vercel.
2. **قفل قواعد Firestore Database:**
   - اذهب إلى **Firestore Database ← Rules** والصق الكود التالي ثم اضغط **Publish**:
   ```js
   rules_version = '2';

   service cloud.firestore {
     match /databases/{database}/documents {
       match /{document=**} {
         allow read, write: if request.auth != null
           && request.auth.token.email == 'backend@tablegat.internal';
       }
     }
   }
   ```

---

### الخطوة 2: النشر على Vercel وربطه بـ Firebase
1. ادخل إلى [Vercel](https://vercel.com/) بحساب GitHub واضغط **Add New… ← Project**.
2. اختر مستودع **`tablegat.com`** واضغط **Import**.
3. قبل الضغط على **Deploy**، افتح قسم **Environment Variables** وأضف المتغيرات التالية:

| اسم المتغير | القيمة |
|---|---|
| `FIREBASE_PROJECT_ID` | `tablegat` |
| `FIREBASE_WEB_API_KEY` | قيمة `apiKey` من إعدادات مشروعك في Firebase |
| `FIREBASE_SERVER_EMAIL` | `backend@tablegat.internal` |
| `FIREBASE_SERVER_PASSWORD` | كلمة المرور التي وضعتها لحساب الخادم في Firebase Auth |
| `SESSION_SECRET` | أي نص سري عشوائي طويل (مثال: `TablegatSecretKey#2026!`) |
| `DEFAULT_ADMIN_EMAIL` | البريد الذي تريده لتسجيل دخول الأدمن |
| `DEFAULT_ADMIN_PASSWORD` | كلمة مرور قوية للأدمن |
| `DEFAULT_ADMIN_NAME` | `مدير النظام` |

4. اضغط **Deploy** — وخلال أقل من دقيقة سيعمل الموقع سحابياً ومتصلاً بـ **Firebase Cloud Firestore** مجاناً بالكامل!
5. بعد النشر، سجّل دخولك كأدمن واذهب إلى **⚙️ Firebase والبريد** لتفعيل إشعارات البريد الإلكتروني (Gmail / SMTP) ووضع رابط موقعك في Vercel.

# p2-ecommerce

مشروع P2: API لمتجر إلكتروني بـ NestJS 12 وPrisma 7.10 وPostgres 18. بيغطي: الـ auth، الـ catalog والـ cart، الـ checkout بخصم stock ذري، الـ idempotency، الـ webhooks الموقّعة، الـ reconciliation، وDocker.

## التشغيل

```powershell
fnm use                 # يقرأ .node-version (26)
npm install
npm run typecheck       # prisma generate + tsc --noEmit
npm run lint
npx prettier --check .
npm run build           # prisma generate + nest build
npm test                # محتاج Docker شغّال
```

مفيش Node type stripping هنا زي p1: NestJS محتاج decorators وـ`emitDecoratorMetadata`، وده Node مش بيشغّله. فعندنا build step: `nest build` (tsc) بيطلّع `dist/` وـ`npm start` بيشغّل `node dist/main.js`. وفي الـ tests بنستخدم Vitest مع `unplugin-swc`، لأن esbuild بتاع Vite بيرمي الـ decorator metadata وبدونه الـ DI مبيشتغلش.

الـ module format هو **CommonJS** (الافتراضي في Nest CLI، وأقل مشاكل مع decorators وVitest). الـ Prisma generator متظبّط بـ `moduleFormat = "cjs"` وبيطلّع الـ client في `src/generated/prisma` (مش في git، `npm run prisma:generate` بيعمله).

لتشغيل الـ app على جهازك (Postgres على **5435** عشان مفيش تعارض مع p0 وf3 وp1):

```powershell
Copy-Item .env.example .env
docker compose up -d --wait postgres
npm run migrate:deploy      # prisma migrate deploy على الـ schema الافتراضي (public)
npm run dev                 # nest start --watch
```

أو الـ stack كله في Docker (app على **3001**، وبيشغّل `migrate` مرة واحدة قبل الـ app، وبيعمل admin من `ADMIN_EMAIL` وـ`ADMIN_PASSWORD`):

```powershell
npm run stack:up            # docker compose up -d --build --wait
$base = 'http://localhost:3001'
$json = @{ 'Content-Type' = 'application/json' }
$login = Invoke-RestMethod "$base/auth/login" -Method Post -Headers $json -Body '{"email":"admin@shop.local","password":"dev-admin-password"}'
$auth = @{ Authorization = "Bearer $($login.accessToken)" }
$p = Invoke-RestMethod "$base/products" -Method Post -Headers ($json + $auth) -Body '{"sku":"MUG-1","name":"Mug","priceCents":1200,"currency":"USD","stock":10}'
Invoke-RestMethod "$base/cart/items" -Method Post -Headers ($json + $auth) -Body (@{ productId = $p.id; qty = 2 } | ConvertTo-Json)
Invoke-RestMethod "$base/orders/checkout" -Method Post -Headers ($json + $auth + @{ 'Idempotency-Key' = [guid]::NewGuid().ToString() }) -Body '{}'
npm run stack:down          # بيمسح الـ volumes كمان
```

## الـ tests

الـ tests بتشغّل container واحد `postgres:18` لكل run (في `test/global-setup.ts`). كل ملف test بيعمل **schema** خاص بيه: `test/helpers.ts` بيعمل `CREATE SCHEMA`، وبيطبّق ملفات `prisma/migrations/*/migration.sql` بـ `SET search_path`، والـ Prisma client بيشتغل بـ `new PrismaPg(..., { schema })`. اتأكدنا إن الـ SQL المتولّد مفيهوش `"public".` ثابت. `prisma migrate deploy` مش بنستخدمه في الـ tests (بيشتغل على الـ schema بتاع الـ URL بس).

`createTestApp()` بيبني الـ app بنفس اللي بيعمله `main.ts`: `createNestApplication({ rawBody: true })` وبعدها `configureApp(app)`. الـ config وـ`Clock` بيتبدّلوا بـ `overrideProvider`. مفيش `sleep`: الـ `FakeClock` بنحرّكه بإيدينا (انتهاء الـ JWT مثلا).

## NestJS لمطوّر Flutter

| في NestJS                      | أقرب حاجة في Flutter                               |
| ------------------------------ | -------------------------------------------------- |
| Module (`@Module`)             | feature وله scope للـ DI (providers + controllers) |
| Provider (`@Injectable`)       | تسجيل في GetIt: `registerSingleton`                |
| Injection token (`CLOCK`)      | الـ key لما تسجّل interface في GetIt                |
| Controller                     | الـ screen: بيستقبل الطلب ويرجّع النتيجة            |
| Guard (`JwtAuthGuard`)         | route guard: بيقرر الطلب يعدّي ولا لأ               |
| Pipe (`ZodPipe`)               | validation للـ input قبل ما يوصل للـ handler       |
| Exception filter               | الـ error handler الأخير: يحوّل الخطأ لـ response   |
| `overrideProvider` في الـ test | تسجيل fake في GetIt قبل الـ test                   |

## الملفات

| ملف                                            | بيعمل إيه                                                                                                                                                 |
| ---------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/main.ts` و`src/configure-app.ts`          | التشغيل، وكل setup مشترك مع الـ tests (الـ filter وـshutdown hooks)                                                                                       |
| `src/app.module.ts`                            | بيجمع الـ modules                                                                                                                                         |
| `src/config/`                                  | الـ env بـ zod مرة واحدة عند البداية، وبيتحقن بالـ token `CONFIG`                                                                                         |
| `src/common/clock.ts`                          | `CLOCK` وـ`SystemClock`: كل كود بيقرا الوقت بيستخدمه                                                                                                      |
| `src/common/problem.filter.ts`                 | كل الأخطاء بـ `application/problem+json` (RFC 9457) وـP2002 ← 409                                                                                         |
| `src/common/zod.pipe.ts`                       | الـ validation: بيرجّع 422 مع `errors: [{ field, message }]` (زي P1)                                                                                       |
| `src/prisma/prisma.service.ts`                 | PrismaClient بـ adapter-pg، وحجم الـ pool وtimeouts الـ transactions من الـ config                                                                        |
| `prisma/schema.prisma`                         | الـ domain كله: User وProduct وCart وOrder وIdempotencyKey وWebhookEvent                                                                                  |
| `prisma/migrations/.../migration.sql`          | الـ SQL المتولّد + CHECK constraints مكتوبة بإيدينا                                                                                                        |
| `src/auth/`                                    | register وlogin (`scrypt`) وJWT وـ`JwtAuthGuard` وـ`RolesGuard`                                                                                           |
| `src/catalog/`                                 | المنتجات، وـ`PricingStrategy` (Strategy) بيتختار بـ factory provider                                                                                      |
| `src/cart/`                                    | السلة والـ totals بالـ cents                                                                                                                              |
| `src/prisma/unit-of-work.ts`                   | `UnitOfWork.run(fn)`: transaction واحدة، وبيعيد المحاولة (بحد أقصى) لو Prisma رجّع `P2034`                                                                 |
| `src/orders/order-state.ts`                    | State machine: جدول الـ transitions المسموحة، وغيرها `IllegalTransitionError` (409)                                                                       |
| `src/orders/order.builder.ts`                  | Builder: بيبني الـ order من الـ cart وبينسخ sku والاسم والسعر (price snapshot)                                                                            |
| `src/orders/orders.service.ts`                 | `checkout` (خصم stock ذري + order + مسح الـ cart في transaction)، وـ`cancel` وـ`transition` وقراءة الـ orders بفحص الـ owner (BOLA)                       |
| `src/orders/checkout.facade.ts`                | Facade: الـ controller بينادي method واحدة، وهي بتنسّق الـ idempotency والـ orders                                                                         |
| `src/orders/orders.controller.ts`              | `POST /orders/checkout` وـ`GET /orders` وـ`GET /orders/:id` وـ`POST /orders/:id/cancel`                                                                   |
| `src/idempotency/`                             | `Idempotency-Key`: claim بالـ unique index، وـreplay وـ409 وـ422، وانتهاء بالـ Clock                                                                      |
| `src/payments/payment-gateway.ts`              | الـ port: `createPayment` وـ`getPayment` وـtoken `PAYMENT_GATEWAY`                                                                                        |
| `src/payments/fake-stripe.adapter.ts`          | adapter في الذاكرة بسلوك شبه Stripe، للـ tests والـ dev (من غير network)                                                                                  |
| `src/payments/webhook-signature.ts`            | `signPayload` وـ`verifySignature` صافيين: `t=..,v1=..` وـHMAC-SHA256 على `${t}.${rawBody}` وـ`timingSafeEqual` بعد فحص الطول، والـ tolerance من الـ Clock |
| `src/payments/webhook.controller.ts`           | `POST /webhooks/payments`: بيقرا `req.rawBody`، وغلط الـ signature ← 400                                                                                  |
| `src/payments/webhook.service.ts`              | event الـ `WebhookEvent` وتغيير حالة الـ order في transaction واحدة، وـduplicate ← 200 من غير تنفيذ تاني                                                  |
| `src/payments/webhooks.module.ts`              | module منفصل عشان نتفادى circular import مع `OrdersModule`                                                                                                |
| `src/reconciliation/reconciliation.service.ts` | `reconcile()` ← `{ expired, fixed }`: بيقفل الـ orders المنتهية وبيصلّح الـ webhooks الضايعة                                                               |
| `src/reconciliation/reconciliation.job.ts`     | `@Interval` بيستدعي `reconcile()` بس، ومقفول في الـ tests بالـ config                                                                                     |
| `src/auth/admin-seed.ts`                       | أول admin من `ADMIN_EMAIL` وـ`ADMIN_PASSWORD` عند البداية                                                                                                 |
| `Dockerfile` و`.dockerignore` و`compose.yaml`  | multi-stage image وstack كامل (app + migrate + postgres)                                                                                                  |
| `test/global-setup.ts` و`test/helpers.ts`      | container واحد، وـschema لكل ملف، وـ`createTestApp`                                                                                                       |

## قرارات اتاخدت

- **الفلوس**: `Int` بالـ cents في كل مكان، وعملة واحدة لكل منتج. السلة بتقبل عملة واحدة بس (غير كده 409)، لأن الـ total محتاج عملة واحدة.
- **الـ validation**: 422 مع قايمة الحقول (زي P1). الـ JSON المكسور 400 من الـ body parser. الـ pipe بيتحط على كل route بنفسه (`@Body(new ZodPipe(schema))`)، مفيش pipe عام.
- **الـ CHECK constraints** في الـ migration: `stock >= 0` وـ`qty > 0` وـ`price >= 0`. الـ database هي خط الدفاع الأخير ضد الـ oversell. Prisma بيرجّع كسر الـ CHECK كـ `P2039` ورسالته فيها اسم الـ constraint.
- **الـ JWT**: `HS256` متثبّت في الـ verify، وبنتحقق من `iss` وـ`aud` وـ`exp`، ووقت التحقق من الـ `Clock` بتاعنا. الـ `alg: none` بيتقفل لأن الـ algorithm بتحدده إنت مش الـ token (RFC 8725).
- **الباسوردات**: `crypto.scrypt` (N=2^17 وr=8 وp=1 حسب OWASP)، والـ parameters متخزّنة مع الـ hash.
- **ESLint**: `consistent-type-imports` مقفول عمدا. الـ autofix بتاعه بيحوّل `import { Foo }` لـ `import type`، وده بيمسح الـ class من الـ DI metadata، والغلط بيظهر وقت التشغيل بس.
- **تنبيه**: الـ `schema` option في الـ adapter بيأثّر على استعلامات Prisma الـ models، مش على الـ raw SQL (`$queryRaw`). أي raw SQL على جدول لازم يتكتب باسم الـ schema.

## الـ checkout والـ idempotency

- **الـ stock**: `updateMany({ where: { id, stock: { gte: qty } }, data: { stock: { decrement: qty } } })` وبعدها بنفحص الـ `count`. لو صفر يبقى حد سبقنا، ونرمي `OutOfStockError` (409) والـ transaction كلها بتتلغي. من غير read ثم write، فمفيش oversell. الـ concurrency test: stock 5 وـ10 checkouts مع بعض ← 5 نجحوا بالظبط.
- **الـ payment بره الـ transaction**: الـ gateway بيتنادى بعد الـ commit. لو وقع بنلغي الـ order وبنرجّع الـ stock والـ cart ونرد 503.
- **الـ Idempotency-Key**: بنعمل claim للمفتاح الأول (insert بـ unique على `key + userId`). مفتاح ناقص ← 400، نفس المفتاح ونفس الطلب ← نفس الرد بالظبط (مع `Idempotent-Replayed: true`)، لسه شغال ← 409، نفس المفتاح بطلب مختلف ← 422. نتيجة 4xx بتتخزّن وبتتعاد. نتيجة 5xx بتحرّر المفتاح عشان الـ retry يشتغل. المفاتيح بتنتهي بعد `IDEMPOTENCY_TTL_SECONDS` حسب الـ `Clock`.
- **`note` في الـ body**: الـ checkout مفيهوش input حقيقي (الـ cart هو الـ input)، فـ`note` اختياري بس عشان يبقى في payload يتعمله fingerprint.

## الـ webhooks والـ reconciliation

- **الـ signature**: الـ provider بيبعت `Stripe-Signature: t=<unix>,v1=<hex>`. بنحسب HMAC-SHA256 على `${t}.${rawBody}` بالـ bytes الأصلية. لو الـ body اتعمله parse ورجع اتكتب (مسافات مختلفة) الـ signature بتفشل، عشان كده `rawBody: true` في `main.ts` وفي الـ tests. بنقبل أكتر من `v1` وبنتجاهل أي scheme تاني، والـ tolerance (300 ثانية) بتتحسب من الـ `Clock`.
- **الـ event**: `payment.succeeded` ← `PAID`، وـ`payment.failed` ← `CANCELLED` مع رجوع الـ stock. الـ event id متخزّن بـ unique، والـ insert بتاعه في نفس الـ transaction مع تغيير الـ order. لو ال insert أولا وبعدها crash كان الـ event هيتعلّم processed من غير ما يتنفذ. الحل العام للمشكلة دي هو الـ outbox في P3.
- **أحداث غريبة**: order مش موجود، أو transition مش مسموح (دفع جه بعد cancel)، بترجّع 200 وبتتسجّل (`processedAt` فاضي). لو رجّعنا 4xx أو 5xx الـ provider هيعيد نفس الـ event أيام. لاحظ إن دفع جه لـ order اتلغى معناه فلوس اتاخدت، وده محتاج refund (برا نطاق المشروع).
- **الـ reconciliation**: الـ webhook ممكن يضيع، فـ`reconcile()` بتبص على الـ orders اللي لسه `PENDING_PAYMENT`: لو الـ provider بيقول `succeeded` ← `PAID` (حتى لو الوقت عدّى)، ولو الوقت عدّى ومدفعش ← `EXPIRED` مع رجوع الـ stock. تشغيلها تاني مبيغيّرش حاجة. الـ gateway الحالي ملوش `cancel`، فـ order اتعمله `EXPIRED` ممكن يتدفع بعدها، وده بيظهر كـ event "ignored".
- **الـ admin الأول**: مفيش endpoint بيعمل admin. لو `ADMIN_EMAIL` وـ`ADMIN_PASSWORD` متظبطين، `AdminSeed` بيعمل المستخدم عند البداية لو مش موجود (ومبيغيّرش مستخدم موجود).

## الـ Docker

الـ `Dockerfile` على مرحلتين: `build` (dev dependencies + `prisma generate` + `nest build`) وـruntime (`node:26-slim` وـ`npm ci --omit=dev` وـ`USER node` وـ`HEALTHCHECK` وـ`CMD` بصيغة exec). الـ Prisma CLI dev dependency، فالـ migrations بتتطبّق من service مستقل `migrate` بيستخدم مرحلة `build` وبيخلص، والـ app `depends_on` عليه بـ `service_completed_successfully` وعلى Postgres بـ `service_healthy`.

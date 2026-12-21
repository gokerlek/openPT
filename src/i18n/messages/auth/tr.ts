/**
 * Giriş: danışanın kare kodla katılımı (`/join`), girişi (`/giris`: ana ekran uygulamasının aktarım anahtarı, yeni kare
 * kod), antrenör girişi (`/login`), giriş uçlarının mesajları (`client-auth-routes.ts`, `api/auth`) ve giriş kodu
 * e-postası.
 */
const tr = {
  /** Form alanı doğrulama mesajları (`schemas/auth.ts`). */
  validation: {
    email: 'Geçerli bir e-posta adresi yaz.',
    emailTooLong: 'E-posta adresi çok uzun.',
    code: (length: number) => `${length} haneli kodu gir.`,
  },
  /** Giriş uçlarının yanıtları (`lib/client-auth-routes.ts`). */
  routes: {
    foreignOrigin: 'Bu istek bu siteden gelmedi.',
    jsonRequired: 'İstek JSON olmalı.',
    unavailable: 'Şu an giriş yapılamıyor. Biraz sonra tekrar dene.',
    invalidRequest: 'İstek geçersiz.',
    /** Aktarım anahtarı geçersiz, kullanılmış ya da kapatılmış (`/api/giris/aktarim`). */
    handoffGone: 'Bu giriş bağlantısı artık geçerli değil. Antrenöründen yeni bir kare kod iste.',
    /** Tarayıcıda başka danışanın oturumu açıkken kare kodla giriş (`/api/join`): açık onay. */
    switchConfirm: 'Bu telefonda başka biri olarak girişlisin. Devam edersen o oturum kapanır ve bu davetle girersin.',
    /** Oturum yokken oturum gerektiren giriş ucu (`/api/giris/baglanti`). */
    signedOut: 'Bu telefonda oturumun açık değil.',
    codeLength: (length: number) => `Kod ${length} haneli olmalı.`,
    /** Apple uygulamalarından giriş (`lib/app-routes.ts`). */
    app: {
      accountNotFound: 'Hesap bulunamadı. Antrenöründen bu e-postayı kaydetmesini iste.',
      tokenInvalid: 'Hesabın doğrulanamadı. Yeniden giriş yap.',
      providerOff: 'Bu giriş yöntemi bu sunucuda kapalı.',
    },
    /** Kare kodla giriş reddedilince (nedene göre); `none` bilinmeyen kimlik ve davetsiz danışan için de. */
    join: {
      invalid: 'Kod yanlış. Antrenörünün verdiği kodu kontrol et.',
      locked: 'Çok fazla yanlış deneme oldu. Antrenöründen yeni bir kare kod iste.',
      used: 'Bu kod daha önce kullanılmış. Antrenöründen yeni bir kare kod iste.',
      expired: 'Kodun süresi dolmuş. Antrenöründen yeni bir kare kod iste.',
      none: 'Geçerli bir davet bulunamadı. Antrenöründen yeni bir kare kod iste.',
      archived: 'Bu hesap kapalı. Antrenörünle görüş.',
    },
  },
  /** `/giris` ekranı (`giris/new-code.tsx`, `giris/handoff-sign-in.tsx`). */
  loginScreen: {
    newCodeTitle: 'Antrenöründen yeni kare kod iste',
    newCodeBody: 'Bu telefonda oturumun açık değil. Antrenörünün göstereceği yeni kare kodu telefonunun kamerasıyla okut.',
    loggedOutTitle: 'Çıkış yaptın',
    loggedOutBody: 'Tekrar girmek için antrenöründen yeni bir kare kod iste ve telefonunun kamerasıyla okut.',
    enterCode: 'Kodu elle gir',
    /** Tarayıcı sekmesinde anahtar kendiliğinden kullanılmaz: kısa açıklama ve düğme. */
    confirmTitle: 'Girişe devam et',
    confirmBody: 'Bu bağlantı bu telefonda oturumunu açar. Bağlantıyı sen açtıysan devam et.',
    continue: 'Devam',
    signingIn: 'Giriş yapılıyor…',
    retry: 'Tekrar dene',
  },
  /** Danışanın girişi (`/giris`). */
  login: {
    title: 'Giriş',
    welcomeBack: 'Tekrar hoş geldin.',
    trainerPrompt: 'Antrenör müsün?',
    trainerLink: 'Buradan gir',
  },
  /** Kare kodla katılım (`/join`). */
  join: {
    title: 'Katıl',
    sessionClosed: 'Oturumun kapandı. Antrenöründen yeni bir kare kod iste.',
    failed: 'Giriş yapılamadı.',
    brokenLink: 'Bağlantı bozuk. Kare kodu yeniden okut.',
    welcome: 'Antrenmanına hoş geldin.',
    stepLabel: (step: number, total: number) => `Adım ${step} / ${total}`,
    confirmTitle: 'Kodunu onayla',
    confirmBody: 'Kare koddan geldiysen kod hazır. Sonra uygulamayı ana ekrana ekleyeceksin.',
    scanTitle: 'Kare kodu okut',
    scanBody: 'Antrenörünün gösterdiği kare kodu telefonunun kamerasıyla okut ya da gönderdiği bağlantıyı aç.',
    codeLabel: 'Davet kodu',
    codeHint: (length: number) => `Antrenörünün verdiği ${length} haneli kod. Bir kez kullanılır.`,
    continue: 'Devam',
    /** Son adım (`join/install-step.tsx`). */
    installStep: {
      title: 'Uygulamayı ana ekrana ekle',
      body: 'Girdin. Programın ana ekrandaki simgeden, tarayıcı çubuğu olmadan tam ekran açılsın; uygulama da kendiliğinden girer.',
      installedBody: 'Uygulama yüklendi. Programın bundan sonra ana ekrandaki simgeden açılır.',
    },
  },
  /** Antrenör girişi (`/login`). */
  trainer: {
    tagline: 'Güçlü antrenman. Akıllı koçluk.',
    /** `?error=` kodları (GitHub dönüşü). */
    errors: {
      yetkisiz: 'Bu GitHub hesabı uygulamanın sahibi değil.',
      iptal: 'GitHub girişi yarıda kaldı.',
      oturum_suresi: 'Giriş isteğinin süresi doldu. Tekrar dene.',
      github_hatasi: 'GitHub ile bağlantı kurulamadı. Tekrar dene.',
      github_kapali: 'GitHub girişi bu kurulumda yapılandırılmamış.',
      kod_yok: 'GitHub yetki kodu gelmedi. Tekrar dene.',
    },
    failed: 'Giriş yapılamadı.',
    github: 'GitHub ile devam et',
    githubHint: 'Antrenör girişi. Uygulamanın sahibi olan hesapla açılır.',
    /** İki ortam değişkeninin adı arasına girer (adlar `<code>` ile yazılır): önce + ad + arası + ad + sonra. */
    githubMissing: { before: 'GitHub girişi için ', between: ' ve ', after: ' tanımlanmalı.' },
    fallback: 'yedek yol',
    clientHint: 'Danışansan antrenörünün verdiği kare kodu kullan.',
    emailLabel: 'E-posta adresi',
    emailPlaceholder: 'ornek@eposta.com',
    sendCode: 'Giriş kodu gönder',
    sending: 'Gönderiliyor…',
    codeSent: 'Giriş kodu gönderildi.',
    codeValidity: 'Kod 5 dakika geçerli, tek kullanımlık.',
    codeLabel: (email: string, length: number) => `${email} adresine gönderilen ${length} haneli kod`,
    verify: 'Giriş yap',
    verifying: 'Kontrol ediliyor…',
    changeEmail: 'Adresi değiştir',
  },
  /** `api/auth/*` yanıtları. */
  api: {
    codeFailed: 'Kod hatalı ya da süresi doldu. Gerekirse yeni kod iste.',
    unavailable: 'Şu an giriş yapılamıyor. Biraz sonra tekrar dene.',
  },
  /** Giriş kodu e-postası (`lib/mail.ts`). */
  mail: {
    subject: (code: string) => `Giriş kodun: ${code}`,
    body: (code: string) =>
      `Giriş kodun: ${code}\n\nKod 5 dakika geçerli ve tek kullanımlıktır. Bu isteği sen yapmadıysan yok sayabilirsin.`,
  },
};

export default tr;

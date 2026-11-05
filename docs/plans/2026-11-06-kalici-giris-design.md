# Kalıcı giriş: kare kod bir kez, PT kesene kadar

> 2026-11-06. Kullanıcının kararları:
> - Danışan kare kodu bir kez okutur ve PT erişimi kapatana kadar girişli kalır.
> - **Şifre tamamen kalkar.**
> - Telefon değişir, uygulama silinir ya da danışan çıkış yaparsa PT yeni kare kod verir.
> - Uygulama içinde satış yok.

## Neden

**Bugünkü sorunlar:**
- Danışan oturumu 30 gün sabit ve kullanıldıkça uzamıyor (`SESSION_DAYS`). Danışan 30 günde bir şifre giriyor.
- iPhone'da ana ekrana eklenen uygulama Safari'nin çerezlerini görmüyor, bu yüzden ilk açılışta şifre istiyor.
- Katılımdaki şifre adımı, danışanın ilk deneyimindeki en ağır adım.

**Bundan sonra:** uygulama mağaza kabuğuna da girecek. Orada kare kod uygulamanın içinde okutulacak; giriş düzeni aynı kalmalı.

## Davranış

1. **Katılım.** PT yeni kare kod üretir. Danışan okutur, "Devam"a dokunur, oturum açılır. Ardından ana ekrana ekleme adımı gelir, sonra `/me`. Şifre adımı yok.
   - Davet kodunun kuralları aynen kalır: 8 hane, 7 gün, HMAC özeti, `sha` kilidi, deneme sayacı, POST ile kullanım.
2. **Oturum PT kesene kadar sürer.**
   - Danışan çerezi uzun ömürlü olur: tarayıcıların üst sınırı 400 gün.
   - Danışan uygulamayı kullandıkça çerez ve imzalı oturumun süresi yenilenir, yani kayan süre.
   - Oturum yalnız şu durumlarda biter:
     - PT "Erişimi kapat" der (`access.version` artar, bugünkü kuşak denetimi);
     - danışan arşivlenir ya da silinir;
     - danışan çıkış yapar;
     - telefon 400 gün hiç açılmaz.
3. **iPhone ana ekran uygulaması kendiliğinden girer.**
   - Oturumu açık danışanın sayfalarındaki uygulama kimliği dosyası (manifest) bağlantısı tek kullanımlık bir aktarım anahtarı taşır. Uygulamanın açılış adresi `/giris?c=<id>&h=<anahtar>` olur.
   - **Anahtar:** imzalıdır (`AUTH_SECRET`), amacı "aktarım"dır. İçinde danışan kimliği, oturum kuşağı, rastgele bir tek seferlik değer (nonce) ve 7 günlük son kullanma vardır.
   - **Ana ekran uygulaması ilk açıldığında:**
     - Geçerli oturum varsa (Android, Safari'yle çerez paylaşır) anahtar harcanmaz, doğrudan `/me` açılır.
     - Oturum yoksa ve anahtar geçerliyse (imza, süre, amaç, kimlik eşleşir, kuşak kayıttakiyle aynı, danışan aktif, nonce daha önce kullanılmamış): nonce kullanıldı olarak yazılır (`sha` kilidiyle), oturum açılır, `/me` gelir.
     - Anahtar geçersiz ya da kullanılmışsa "Antrenöründen yeni kare kod iste" ekranı çıkar. Bu ekranda kodu elle girme bağlantısı da olur (`/join?c=`).
   - "Erişimi kapat" kuşağı artırdığı için bekleyen aktarım anahtarları da geçersiz olur.
4. **`/giris`.** Şifre formu kalkar. Bu sayfanın işleri:
   - geçerli oturumu `/me`'ye geçirmek;
   - aktarım anahtarını kullanmak;
   - kimse girişli değilse kare kod istemek.
   Eski yüklemelerin açılış adresi (`/giris?c=<id>`) çalışmaya devam eder.
5. **Çıkış.** Onay metni: "Tekrar girmek için antrenöründen yeni kare kod istemen gerekir."
6. **PT ekranları.**
   - Şifre rozetleri kalkar: "şifre belirledi", "şifresi yok", "çok sayıda yanlış deneme". Durum "Katıldı" ya da "Henüz katılmadı" olur.
   - Davet ekranındaki "Yeni kare kod üret" kalır. Metni "yeni telefon ya da tekrar giriş için" diye güncellenir.
7. **Kaldırılanlar:**
   - şifre belirleme ve giriş uçları (`/api/giris`, `/api/me/password`);
   - `password-rules.ts`;
   - şifre kartı ve formları;
   - `auth.json` okuma ve yazma.
   Eski kayıtlarda kalan `auth.json` ve `access.passwordSetAt`/`loginLockedAt` alanları okunmaz. Şemada isteğe bağlı kalırlar; eski kayıtlar hata vermez.

## Güvenlik notları

- Aktarım anahtarı yalnız oturumu açık danışana, kendi sayfasının HTML'inde verilir. URL'ye kişisel veri girmez (kimlik zaten adreste).
- Anahtar tek kullanımlıktır ve 7 gün geçerlidir. Kullanıldıktan sonra açılış adresinde kalması bir şey açmaz.
- Kayan oturumun yenilenmesi kuşak denetimini atlamaz. Kuşak her danışan ekranında, kayıt okunurken denetlenmeye devam eder.
- Kodun ve anahtarın kendisi hiçbir yere yazılmaz: günlük, commit mesajı, yanıt gövdesi, önbellek.

## Uygulamaya bırakılanlar

- **Yenilemenin yeri:** proxy (her istekte) ya da danışan uygulaması açılırken çağrılan bir uç olabilir. Seçim gerekçesiyle raporlanır.
- **Nonce'un saklandığı yer:** danışan reposunda küçük bir dosya ya da `client.json` içinde sınırlı bir liste olabilir.

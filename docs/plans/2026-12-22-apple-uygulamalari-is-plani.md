# openPT Apple uygulamaları: iş planı

22 Aralık 2026. Ekranlar, parça seçimi ve akış belgesi onaylanmadan yazılmaz. Ekrandan bağımsız çekirdek şimdiden yazılıyor.

## Ne yapıyoruz

Tek bir openPT uygulaması: iPhone, iPad, Mac ve Apple Watch. Koç da danışan da aynı uygulamayı indirir; hangi ekranları göreceğini hesabı belirler. Web'de yalnız kurulum kalır. Herkes kendi sunucusunu kurar ve uygulamayı ona bağlar.

## Kararlar

| Konu | Karar | Neden |
|---|---|---|
| Uygulama dili | Swift, SwiftUI | Sağlık, saat, kamera ve kilit ekranı doğrudan Swift ile gelir |
| Rust | Kullanmıyoruz | Rust'ın kazancı aynı kodu Android'le paylaşmak. Yalnız Apple'da ek derleme ve bağlama yükü getirir. Vücut noktalarını Apple'ın Vision'ı zaten hızlı bulur; kalan iş açı hesabıdır |
| Go ile yeni sunucu | Yazmıyoruz | Eldeki sunucuda öneri, ilerleme ve kısıt kuralları yazılmış ve testli. Dil değiştirmek davranış kazandırmaz |
| Sunucu | openPT'nin bugünkü sunucusu, ekranları sökülmüş hâli | Kurulum sayfası ve uygulamaların konuştuğu API kalır |
| Veri | GitHub ile başlar | Çalışıyor ve kurulumu var. Depolama tek bir arayüzün arkasına alınır; veritabanına geçiş uygulamayı değiştirmez |
| Danışan girişi | Google ya da Apple hesabı | Koç danışanı e-postasıyla kaydeder, danışan o hesapla girer. Kayıtlı değilse "hesap bulunamadı". Kare kod yalnız sunucu adresini taşımak ve yedek giriş için kalır |
| Koç girişi | GitHub, bugünkü gibi | Koçun hesabı bütün danışanların sağlık verisini açar; oturumu tek tek kapatılamadığı için Google'a açılmadı |
| Paylaşılan Swift kodu | `OpenPTKit` paketi | Veri modeli, API istemcisi, açı hesabı ve tasarım sistemi dört cihazda ortak |

**Telefonda veri saklama:** asıl kayıt sunucudadır. Ama salonda internet kesilebilir, bu yüzden o günün antrenmanı ve henüz gönderilmemiş setler telefonda durur, gidince silinir. Bu olmadan set kaybedilir.

**GitHub'ın sınırı:** aynı anda çok danışan antrenman yapıyorsa ve koç canlı izliyorsa yavaş kalır. O gün gelirse veritabanına geçilir.

## Apple'ın kamera ölçümü (iOS 27.3, 14 Aralık 2026)

Sağlık uygulamasına 12 test geldi. Liste ve yönlendirmeler, bu Mac'teki iOS 27.3 simülatörünün arayüz metinlerinden okundu:

- **Esneklik:** kol kaldırma, dirsek bükme, kalça ve diz bükme, hamstring esnetme, baldır esnetme
- **Denge:** tek ayak üstünde durma
- **Kuvvet ve hareket:** baş üstü squat, otur kalk, plank, şınav, dizde şınav
- **Kondisyon:** yerinde adım testi (saat, AirPods Pro 3 ya da nabız bandı gerekir)

**Bağlanabilir miyiz?** Doğrudan hayır. iOS 27.3 SDK'sında bu testleri başlatan ya da açı, tekrar ve biçim sonucunu okuyan açık bir uç yok. Kondisyon testinin karşılığı olan VO₂ max ve nabız toparlanması Sağlık'ta açık veri türleridir; testin bunları oraya yazdığı gerçek telefonda doğrulanacak.

**Benzerini yapabilir miyiz?** Evet. Aynı temel araç, Vision'ın vücut noktaları, bize de açık (iki ve üç boyutlu). Kendi ölçüm ekranımız Apple'ın akışını izler:

1. Telefon dik olarak duvara yaslanır; ekranda eğim göstergesi "daha dik", "daha yatık", "tam burası" der.
2. Danışan geri gider; bütün vücut çerçeveye girene kadar sesle yönlendirilir.
3. Hareket önce videoyla gösterilir.
4. El kaldırılınca başlar, telefona dokunmak gerekmez.
5. Açı ve tekrar canlı izlenir; hile hareketi ("dizler içe", "topuk kalktı") sesle söylenir.
6. Ölçüm bozulursa nedeni yazılır: ışık, bol giysi, kadraj, ikinci kişi.

Görüntü kaydedilmez; yalnız açılar saklanır. Eski ölçümler başka bir modelle alındığı için yeni ölçümlerle aynı grafikte kıyaslanmaz. Apple'ın metni ve görseli kopyalanmaz.

## Ekran kuralları

- Önce parçalar seçilir, sonra ekranlar tek bir çalışan uygulama olarak birleşir: her yere basılır, telefon ve saat aynı antrenmanı gösterir.
- Hiçbir seçim alttaki içeriği kaydırmaz. Yeni bilgi için yer baştan ayrılır.
- Her dokunuşun kısa bir hareketi ve titreşimi olur; hareketi azalt ayarında sadeleşir.
- **Su:** ortada bardak, solda eksi, sağda artı. Her dokunuş bir yudumdur, 10 yudum bir bardak.
- **Antrenmanın üç görünümü:** tek set (önceki ve sonraki görünür), hareketin bütün setleri, bütün antrenman. Üçünde de ağırlık, tekrar ve set artırılır; artan ağırlık, süper set, devre ve ek tur aynı kuralla yürür.
- **Saat:** tekerlek ya da dokunuşla ağırlık ve tekrar, "Tamam" ile kayıt, kendiliğinden sıradaki. Tekerlek aletin gerçek adımlarında durur.

## Yürüyüş ve koşu

Canlı süre, mesafe, tempo ve nabız. İsteğe bağlı tempo önerisi: ilk 3 dakika sessizdir, nabız 10 saniye hedefin altında kalırsa "biraz hızlan", üstünde kalırsa "biraz yavaşla". Aynı öneri dakikada en çok bir kez gelir, danışan dururken gelmez. Uyarı sınırı aşılınca öneriler kapalı olsa da "yavaşla" der.

**Apple izin verir mi?** Okuduğumuz inceleme kurallarında bunu yasaklayan bir madde yok, Apple'ın kendi antrenman araçlarında da nabız ve tempo uyarısı var. Şartları: ölçümün nasıl yapıldığını ve tıbbi cihaz olmadığını yazmak, sağlık verisini reklamda kullanmamak ve iCloud'a koymamak, başkasıyla (AI dahil) paylaşmadan önce açık izin almak. Kesin kararı inceleme verir.

## Kapsam

**Danışan:** Bugün, hazır oluşluk soruları, antrenman, dinlenme (nabza göre uzayan), özet ve başarı görseli, geçmiş ve rekorlar, ilerleme, kas haritası (iç kaslar dahil), kamera ölçümü, beslenme, arkadaş.

**Koç:** danışanlar, canlı izleme, program ve şablon, ölçümler, mesaj ve uyarılar, AI koçun önerilerini onaylama, arkadaşlık onayı.

**Saat:** antrenmanı başlatma, set onayı, canlı nabız, dinlenme ve titreşim. Nabız ve antrenman Apple Sağlık'a yazılır. Mac'te Sağlık verisi yoktur, sunucudan görür.

**Beslenme (Easy Dude):** öğün, su, makro hedef, kiler, tarif ve haftalık plan. Veri şemaları ve hesaplar taşınır, ekranlar yeniden yazılır. Öğün ve su Sağlık'a da yazılır.

**Arkadaş:** iki danışan birbirini ekler, koç onaylar. Easy Dude'daki "hane" bunun üstüne oturur: ortak kiler ve yemek planı. Kilo, ölçüm ve sağlık verisi varsayılan olarak paylaşılmaz.

**Rekor ve geçmiş:** harekete bağlıdır, programa değil. Aynı hareket başka programda da son ağırlığı ve tekrarı getirir.

**AI koç:** anahtar sunucuda durur. Sağlık verisi AI'ya gitmeden önce danışandan bir kez açık izin alınır.

**Kalkanlar:** web'deki koç ve danışan ekranları, cihaz ve parça oluşturma, uygulama içi tema düzenleme. Cihaz listesi sabit gelir (listeyi koç verecek); danışan ve koç yalnız antrenman girer. Logo ve ana renk web kurulumunda seçilir, uygulama oradan alır.

## Sıra

1. **Bileşen seçimi:** on iki parça, üçer öneri, Claude Design'da. *(hazır, seçim bekliyor)*
2. **Renk ve tasarım sistemi**, açık ve koyu.
3. **Bütün ekranlar**, dört cihaz için tıklanabilir. Onay.
4. **Akış belgesi (artifact):** giriş ve davet, API, veri alışverişi, GitHub düzeni, çevrimdışı eşitleme, saat, AI, arkadaşlık. Onay.
5. **Temel:** `OpenPTKit`, uygulama girişi, otomatik kontroller. *(ekrandan bağımsız kısmı yazıldı)* Kalan: Sağlık, saat ile telefon bağı ve telefonda saklama.
6. **Danışan iPhone ve saat:** giriş, Bugün, antrenman, nabız, özet, geçmiş. Koçun kendi telefonunda deneme, sonra TestFlight.
7. **Koç:** iPad, Mac, iPhone. Bitince web koç paneli kalkar.
8. **Kamera ölçümü**, gerçek telefonla.
9. **Beslenme ve arkadaş.** Easy Dude verisi taşınır.
10. **AI koç, başarı görselleri, App Store.**

## Çalışma biçimi

- Her adımda önce test yazılır ve onaylanır, sonra testi geçecek en sade kod.
- Sunucunun gerçek kuralları örnek antrenmanlar üretir, Swift aynı sonucu vermek zorundadır (`src/lib/swift-fixtures.test.ts`). Sunucuda bir kural değişirse test kırılır.
- Türkçe ve İngilizce her metin birlikte eklenir. Koçun yazdığı içerik çevrilmez.
- GitHub'da: her değişiklikte test ve derleme, paket güncellemelerini otomatik açan ve testi geçen küçük güncellemeyi birleştiren düzen, haftalık güvenlik taraması, TestFlight'a otomatik yükleme.
- Hata takibi: uygulama çökmeleri ve sunucu hataları kişisel ve sağlık verisi olmadan toplanır, GitHub'da kayıt açar.
- Eski uygulamalar, yerlerini alan parça kullanımda doğrulanınca ve verisi taşınınca silinir. Her silmeden önce klasör adıyla sorulur.

## Koç gözüyle deneme

Bir ajan öneri motorunu koç gibi, işlev işlev denedi (ekranları ve gerçek cihazı değil).

**Düzeltildi:** zorluğu işaretlemeyen danışana "hedefin altında kaldın" deniyor, koça tıkanma gidiyordu; 20 dakikalık yürüyüşe "+5 saniye" öneriliyordu; saat ve telefonun ayrı yazdığı aynı set iki kez sayılıyordu (uygulama artık soracak).

**Koçun kararı gerekiyor:**

| Konu | Bugün | Öneri |
|---|---|---|
| Kutudaki ağırlık | Geçen seferki; motorun artışı yalnız yazıda | Motorun önerdiği ağırlık dolu gelsin |
| Bugün 9/10 ağrı, geçmiş yok | Plan değişmiyor | 7 ve üstünde o hareket geçilsin, koça haber gitsin |
| Uzun ara | 35 gün de 90 gün de yaklaşık %90 | 8 haftadan sonra daha düşük başlasın |
| Halterden dambıla geçiş | En hafif dambıldan başlıyor | İlk set için koç başlangıç ağırlığı girsin |

**Eksik işlevler, önem sırasıyla:** antrenman içinde "Ağrım var"; "alet dolu" için hızlı değişim; koça toplu onay; kayıt tutmayan danışan uyarısı; bitmiş antrenmanda düzeltme.

## Açık riskler

- **Giriş ayarları:** Google ve Apple istemci kimlikleri uygulamanın sahibinden gelir; her sunucuya aynı kimlik yazılır. Onlar gelmeden giriş gerçek hesapla denenemez.
- **Bildirim:** Apple bildirimi yalnız uygulamanın sahibinin anahtarıyla gider. Kendi sunucunda sorun yok; başkalarının sunucuları için küçük bir aktarıcı gerekir.
- **App Store incelemesi:** inceleyen kişinin girebileceği bir deneme sunucusu gerekir.
- **Kamera ölçümü** simülatörde denenemez, gerçek telefon ister.
- **Disk:** Mac'te 16 GB boş; simülatör ve derleme için dar.
- **Web kalkınca** Android kullanan danışan giremez.

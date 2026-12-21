# Danışan tarafını iPhone uygulamasına çevirmek

> Yerini [Apple uygulamaları iş planı](2026-12-22-apple-uygulamalari-is-plani.md) aldı: koç tarafı da uygulama oluyor.

22 Aralık 2026. Kullanım: PT'nin kendi danışanları, ticari değil.

## Karar önerisi

**Danışan uygulamasını Swift ile, yeni bir arayüzle sıfırdan yazalım. Sunucuyu ve PT panelini sıfırdan yazmayalım.**

- Arayüz beğenilmiyor ve zaten Swift'e taşınamıyor; onu korumanın faydası yok.
- Asıl değer ekranlarda değil hesaplarda: ağırlık önerisi, ilerleme, kısıt süzgeci, çevrimdışı kayıt. Bunlar yazılmış ve testli. Yeniden yazmak aynı hataları yeniden yaşamak olur.
- PT paneli masaüstünde program hazırlamak için; web'de kalması doğru.

## Elimizde ne var (kod ölçüldü, testler hariç)

| Parça | Satır | iPhone uygulamasında |
|---|---|---|
| Danışan ekranları | 13.700 | Atılır, SwiftUI ile yeniden tasarlanır |
| Ortak arayüz parçaları | 17.800 | Atılır; kas haritasının çizim verisi taşınabilir |
| PT paneli | 16.800 | Web'de aynen kalır |
| Kurallar ve hesaplar (`src/lib`) | 44.900 | Sunucuda kalır; antrenman sırasında çevrimdışı gereken kısım Swift'e çevrilir |
| Sunucu uçları | 3.200 | Kullanılır, eksikleri eklenir |
| Metinler (TR/EN) | 15.400 | Danışan kısmı aktarılır |
| Testler | 40.700 | Swift tarafının doğru hesapladığını sınamak için örnek kaynağı |

Danışan için 23 sunucu ucu hazır: antrenman, set kaydı, su, yoklama, kısıt, program, AI koç. **Eksik olanlar:** Bugün, geçmiş, ilerleme ve program listesi. Bunları web sayfaları veriyi doğrudan okuyarak çiziyor; uygulama için uç yazılmalı.

Bu Mac'te Xcode 27.3 ve Swift 6.4 kurulu. Diskte 17 GB boş yer var; simülatörler için dar, biraz yer açmak gerekir.

## Üç yol

| | Siteyi kabuğa koymak | **Danışanı Swift ile yazmak** | Her şeyi sıfırdan |
|---|---|---|---|
| İş | En az | Orta | En çok |
| Arayüz | Aynı kalır | Yeni | Yeni |
| Apple Sağlık, bant, bildirim | Ek parçayla | Tam | Tam |
| Çevrimdışı salon kullanımı | Zayıf | Güçlü | Güçlü |
| Risk | Apple "yalnız web sitesi" diye reddedebilir | Kuralların iki dilde ayrışması | Çalışan sistemi kaybetmek |

## Yapabileceklerimiz

- Kare kodu uygulamanın içinde okutup bir daha giriş sormamak.
- İnternetsiz antrenman; bağlantı gelince kaydın gitmesi.
- iPhone'da Bluetooth nabız bandı (web'de mümkün değildi) ve nabız düşene kadar uzayan dinlenme.
- Kilit ekranında dinlenme sayacı, bildirim, Apple Sağlık'a antrenman yazma.
- Sonraki aşama: Apple Watch uygulaması. Saatten canlı nabız için saat tarafına da uygulama yazmak gerekir.

## Yapmamamız gerekenler

- İlk sürüme her şeyi koymak. AI koç, kendi programını yazma, kamera ölçümü ve Watch sonraya kalmalı.
- Ağırlık önerisini Swift'te ikinci kez yazmak. Sunucu hesaplar, uygulama gösterir.
- Uygulamadan GitHub'a doğrudan bağlanmak. Anahtar telefona inmemeli; her şey sunucudan geçer.
- Tasarım netleşmeden kod yazmak. Önceki arayüzün sorunu tekrarlanır.

## Masraf ve dağıtım

- **Apple geliştirici hesabı: yılda 99 $.** Ücretsiz hesapla uygulama yalnız kendi cihazlarında ve 7 günde bir yeniden yüklenerek çalışır; danışanlara verilemez.
- **TestFlight** ile başlanır: danışana bağlantı gönderilir, mağazada yayın gerekmez. Her sürüm 90 gün geçerlidir, yani düzenli yeni sürüm çıkarmak gerekir. Kalıcı çözüm App Store'dur; liste dışı yayın da istenebilir.
- **Android kullanan danışan** varsa bugünkü web uygulaması onlar için açık kalmalı.
- **Sunucu:** uygulama telefonda çalışsa da veriyi tutan bir sunucu gerekir. Bugünkü Vercel + GitHub düzeni ilk sürüm için yeterli. OVH VPS'e geçiş ayrı bir iş; öteki küçük projelerle birlikte sonra yapılabilir. Uygulama sunucu adresini kare koddan alırsa taşınma uygulamayı bozmaz.

## Sıra

1. **Tasarım:** 5 ana ekranın tıklanabilir taslağı. Beğenilene kadar kod yok.
2. **Sunucu:** eksik uçlar ve uygulama için giriş anahtarı.
3. **İlk sürüm:** kare kodla giriş, Bugün, antrenman (çevrimdışı), dinlenme sayacı, özet, geçmiş.
4. **Deneme:** önce PT'nin kendi telefonu, sonra TestFlight ile bir iki danışan.
5. **İkinci sürüm:** ilerleme, sağlık yoklaması, su, bildirim, nabız bandı, Apple Sağlık.
6. **Sonra:** Watch, AI koç, kendi programı.

## Sıfırdan yazma promptu

Tasarım onaylandıktan sonra yeni bir oturuma verilecek ilk metin. Köşeli parantezler o zaman doldurulur.

```text
openPT'nin danışan uygulamasını iPhone için sıfırdan yaz: Swift 6, SwiftUI, en az iOS [26].
Yalnız danışan tarafı; PT paneli web'de kalıyor.

KAYNAKLAR
- Sunucu ve kurallar: github.com/gokerlek/openPT. Davranış için docs/SPEC.md ve
  docs/design/antrenman-ekrani.md bağlayıcı; web ekranlarının görünümünü KOPYALAMA.
- Görünüm: onaylanan taslak [bağlantı].

İLK SÜRÜMÜN KAPSAMI
1. Giriş: uygulama içinde kare kod okutma ya da kodu elle yazma. Sunucu adresi kare koddan gelir.
   Giriş anahtarı Keychain'de. PT erişimi kapatana kadar oturum sürer. Şifre yok.
2. Bugün: günün antrenmanı, haftanın programı, başka gün seçebilme.
3. Antrenman: set set kayıt (kg, tekrar, süre), önceki değerler, önerilen ağırlık ve gerekçesi,
   hareket değiştirme, yarım bırakıp devam etme. Tek elle ve terli parmakla kullanılabilmeli.
4. Dinlenme sayacı: arka planda doğru sayar, kilit ekranında görünür, bitince titreşir.
5. Özet ve geçmiş.

KURALLAR
- Çevrimdışı önce: her set önce telefona yazılır, sonra sırayla sunucuya gider. Uygulama
  kapansa da set kaybolmaz. Aynı set iki kez kaydedilmez; çakışma kuralları sunucudaki
  oturum birleştirme koduyla aynı olur.
- Öneri ve ilerleme hesaplarını Swift'te yeniden yazma, sunucudan al.
- Swift'e çevrilen her kural için web testlerindeki örnekleri kullan.
- Türkçe ve İngilizce; PT'nin yazdığı metinler çevrilmez.
- Sağlık verisi günlüğe yazılmaz. Gerçek danışan verisiyle deneme yapılmaz.
- Ödeme, reklam ve üçüncü taraf takip kodu yok.

KAPSAM DIŞI: AI koç, kendi programını yazma, kamera ölçümü, Apple Watch.

ÇALIŞMA BİÇİMİ
Önce eksik sunucu uçlarını listele ve planı göster, onay bekle. Sonra her ekranı bitirip
simülatörde ekran görüntüsüyle göster. Bitti sayılması için: uçak modunda bir antrenman
baştan sona kaydedilir, bağlantı gelince PT panelinde eksiksiz görünür.
```

# Fiyat Robotu

Trendyol ve Hepsiburada satıcıları için **kural tabanlı otomatik fiyatlandırma** yapan masaüstü uygulaması.
Electron + Node.js worker thread'leri + SQLite. 100.000 ürünü yaklaşık **1,5 saniyede** yeniden fiyatlar.
Hesaplanan fiyatlar, istek limitlerine uyan ve hata olunca yeniden deneyen adaptörlerle pazaryerine 1000'lik paketler halinde gönderilir.

![Fiyat Robotu ana ekran](docs/ana-ekran.png)

> Bu proje bir iş başvurusu için hazırlandı. Başvuru ön yazısı için: [ON-YAZI.md](ON-YAZI.md)

## Ekran görüntüleri

| Ürün detayı: rakipler ve fiyat geçmişi | Kural ekranı |
|---|---|
| ![Ürün detayı](docs/urun-detayi.png) | ![Kurallar](docs/kurallar.png) |
| **Entegrasyon: DEMO / CANLI mod** | **Ana ekran: 100.000 ürün yeniden fiyatlandı** |
| ![Entegrasyon](docs/entegrasyon.png) | ![Ana ekran](docs/ana-ekran.png) |

Görseller `npm run screenshots` komutuyla uygulamayı otomatik açıp sürerek yeniden üretilebilir.

## Hızlı başlangıç

```bash
npm install
npm start
```

Gereksinim: Node.js 22.13 veya üstü (önerilen: 24). İlk açılışta 100.000 ürünlük bir demo katalog oluşturulur (~1,3 sn).
API anahtarı girilmeyen pazaryeri **DEMO** modda çalışır. Bu modda gerçek adaptör kodu, rastgele `429` ve `503` hataları döndüren sahte bir sunucuya istek atar. Anahtar girildiğinde o pazaryeri **CANLI** moda geçer.

| Komut | Ne yapar |
|---|---|
| `npm start` | Uygulamayı açar |
| `npm test` | Birim ve entegrasyon testlerini çalıştırır (`node:test`, ek bağımlılık yok) |
| `npm run bench` | 100.000 ürünle hız testi yapar (`npm run bench -- 500000` ile ürün sayısı değiştirilebilir) |
| `npm run smoke` | Electron'u açar, arayüzdeki butonlara tıklayarak uçtan uca test eder |
| `npm run screenshots` | README görsellerini `docs/` klasörüne yeniden çeker |
| `npm run dist` | Kurulum dosyası üretir (`dist/`) |

> **Windows notu:** Projeyi çok uzun bir yola (260 karakter sınırına yakın) koyarsanız Electron
> "Error loading V8 startup snapshot file" hatasıyla açılmaz. `C:\Projeler\fiyat-robotu` gibi kısa bir yol kullanın.

## Mimari

```
┌──────────────── Renderer (arayüz) ────────────────┐
│ Ürün listesi · Rakipler · Kurallar · Canlı log      │  contextIsolation + sandbox,
│ Sayaç (requestAnimationFrame: donma olmadığını      │  sadece preload'daki dar API
│ gösterir)                                           │
└──────────────────────┬─────────────────────────────┘
                       │ IPC (invoke + olaylar)
┌──────────────────────▼──── Ana süreç ──────────────┐
│ repriceJob ── id aralıklarına böl ──► Worker 1..N   │  Worker'lar SQLite'ı SALT-OKUNUR
│      ▲                                  │           │  açar, fiyat motorunu çalıştırır,
│      └── değişenler (typed array, ◄─────┘           │  sadece değişenleri kopyasız döner
│          transfer) ──► 5000'lik transaction'lar      │
│                        products + price_history      │  Tek yazar = kilit çakışması yok
│                        + price_outbox                │
│ syncService ── outbox ──► Trendyol / Hepsiburada    │  1000'lik paket, token bucket,
│                           adaptörleri                │  üstel geri çekilme + Retry-After
└─────────────────────────────────────────────────────┘
```

- **`src/core/pricingEngine.js`**: Saf fonksiyonlardan oluşan fiyat motoru. Veritabanı ya da Electron bilgisi yoktur. Tüm tutarlar tamsayı **kuruş** olarak tutulur, bu sayede kayan nokta hatası oluşmaz.
- **`src/core/repriceWorker.js`**: Worker thread. Kendi id aralığını keyset sayfalama (`WHERE id > ? LIMIT 5000`) ile okur.
- **`src/core/repriceJob.js`**: İşi worker'lara dağıtır, ilerlemeyi bildirir, iptal edilebilir, sonuçları paketler halinde yazar ve her paketten sonra olay döngüsüne nefes aldırır.
- **`src/db/`**: Şema, sürücü (`node:sqlite`, gerekirse `better-sqlite3`), depo ve tekrarlanabilir sahte veri üreticisi.
- **`src/integrations/`**: Token bucket, yeniden deneme mekanizması, ortak adaptör, Trendyol ve Hepsiburada adaptörleri, sahte pazaryeri ve outbox senkron servisi.
- **`src/main/`**: Electron ana süreci, IPC, şifreli kimlik deposu, otomatik güncelleme ve duman testi.

## Fiyat motoru kuralları

Her ürün bir kurala bağlıdır. Kurallar arayüzdeki **Kurallar** sekmesinden düzenlenir.

| Kural | Açıklama |
|---|---|
| Strateji | En düşük rakipten **X TL** ya da **%Y** ucuz olmak |
| Kâr tabanı | `taban = (maliyet + kargo) / (1 − komisyon − hedef marj)`. Bu fiyatta net kâr tam olarak hedef marj kadardır. |
| Min / maks fiyat | Ürün bazında alt ve üst sınır. Taban `max(min fiyat, kâr tabanı)` olarak hesaplanır. |
| Buybox'ı kaybetme | Rakibe yetişmek için marjdan feragat edilebilir, ancak fiyat **başa baş** noktasının (`(maliyet + kargo) / (1 − komisyon)`) altına asla inmez. |
| Rakip yoksa | Fiyatı korur ya da maksimum fiyata çıkar |
| Tek seferlik değişim sınırı | Örneğin %20. Hatalı bir rakip verisi yüzünden fiyatın bir anda çökmesini engeller, fiyat hedefe birkaç adımda yaklaşır. |
| Çelişki | Taban fiyat tavandan büyükse ürüne **dokunulmaz** ve durum raporlanır |

Her kararın bir gerekçe kodu vardır (`Rakibin altına inildi`, `Kâr tabanında durdu` vb.). Bu kod fiyat geçmişine yazılır ve arayüzde gösterilir.

## Performans

`npm run bench` çıktısı (i7-11800H, 16 çekirdek, Node 24, 100.000 ürün, 250.768 rakip fiyatı):

| Worker | Hesaplama | Yazma | Toplam |
|---:|---:|---:|---:|
| 1 | 269 ms | 850 ms | 1.119 ms |
| 2 | 164 ms | 933 ms | 1.097 ms |
| 4 | 140 ms | 899 ms | 1.039 ms |
| 8 | 131 ms | 968 ms | 1.099 ms |

**Yorum:** Hesaplama 1 worker'dan 4 worker'a geçince yaklaşık 2 kat hızlanıyor. Toplam süreyi ise tek yazarlı SQLite yazımı (~92 bin değişiklik × 3 ifade) belirliyor. Bu bilinçli bir tercih: tek yazar olunca kilit çakışması olmuyor ve yazım 5000'lik transaction'lara bölündüğü için arayüz hiç donmuyor. MySQL'de bu darboğaz `INSERT ... ON DUPLICATE KEY UPDATE` ile çok satırlı toplu yazım ve bağlantı havuzuyla paralel yazarlar kullanılarak açılır.

## Pazaryeri entegrasyonları

### Trendyol
- `POST https://apigw.trendyol.com/integration/inventory/sellers/{sellerId}/products/price-and-inventory`
- Gövde `{ items: [{ barcode, salePrice, listPrice }] }` şeklindedir ve istek başına en fazla **1000** kalem içerir. Yanıt olarak `batchRequestId` döner, paket sonucu ayrıca sorgulanır.
- Kimlik doğrulama `Basic apiKey:apiSecret` ile yapılır, `User-Agent: "{sellerId} - SelfIntegration"` başlığı gönderilir.
- Fiyat ve stok **aynı uç noktadan** güncellenir. Robot varsayılan olarak **sadece fiyat** gönderir (`sendStock: false`), böylece eski bir stok değeri gerçek stoğun üzerine yazılmaz.
- Bu işlem için istek limiti hesaba göre **dakikada 350 ile 2000** arasındadır. Adaptörün varsayılan değeri güvenli taraf olan 350'dir (`perMinute` ile değiştirilebilir).
- Trendyol'un eski ürün servisleri **15 Ekim 2026'da kullanımdan kaldırıldı**. Bu yüzden uç nokta yolları adaptörde `paths` seçeneğiyle yapılandırılabilir tutuldu. Canlıya geçmeden önce güncel dokümantasyonla karşılaştırın.

### Hepsiburada
- `POST https://listing-external.hepsiburada.com/listings/merchantid/{merchantId}/price-uploads`
- Gövde `[{ hepsiburadaSku, merchantSku, price }]` şeklindedir ve toplu yükleme olarak gönderilir. Yanıt olarak yükleme `id`'si döner, sonuç `.../price-uploads/id/{id}` adresinden sorgulanır.
- Test ortamı: `https://listing-external-sit.hepsiburada.com` (`baseUrl` seçeneği).

### Ortak davranış
- Her istekten önce **token bucket**'tan jeton alınır. Eşzamanlı paketler adil bir sırayla bekler.
- `429` ve `5xx` yanıtlarında, zaman aşımında ve ağ hatalarında istek **üstel geri çekilme + jitter** ile yeniden denenir. Sunucu `Retry-After` başlığı gönderirse ona uyulur. `4xx` (yetki, doğrulama) hatalarında yeniden deneme yapılmaz.
- Bir paketin hatası diğer paketleri durdurmaz. Başarısız paket outbox'ta `failed` olarak işaretlenir ve **Veri** sekmesinden yeniden kuyruğa alınabilir.
- **Outbox deseni:** Fiyat motoru doğrudan API çağırmaz. Hesaplanan fiyatı `price_outbox` tablosuna yazar (ürün başına tek bekleyen kayıt, UPSERT ile). Gönderim ayrı bir adımdır. Böylece uygulama çökse bile hiçbir fiyat kaybolmaz.

### Güvenlik
- API anahtarları işletim sisteminin anahtar zinciriyle şifrelenir (Electron `safeStorage`: Windows'ta DPAPI, macOS'ta Keychain, Linux'ta libsecret) ve arayüze asla geri gönderilmez.
- Renderer'da `contextIsolation`, `sandbox` ve sıkı bir CSP açıktır. Dış kaynaktan gelen ürün adları `innerHTML` ile değil, DOM API'si ile yazılır.

## Veritabanı

Şema [src/db/schema.js](src/db/schema.js) dosyasındadır ve MySQL'e birebir taşınabilecek şekilde tasarlandı:

| Tablo | Amaç | Önemli indeks |
|---|---|---|
| `products` | Ürün, maliyet, komisyon, kargo, fiyat sınırları, kural | `(marketplace, id)`, `barcode`, `UNIQUE(marketplace, merchant_sku)` |
| `competitor_prices` | Rakip satıcı fiyatları | `(product_id, price_kurus)`: "en düşük rakip" sorgusu kapsayan indeksle tabloya hiç dokunmadan çalışır |
| `rules` | Fiyatlama kuralları | |
| `price_history` | Her fiyat değişikliği ve gerekçesi | `(product_id, created_at)` |
| `price_outbox` | Gönderim kuyruğu | `(status, marketplace, product_id)` |
| `jobs` | İş kayıtları ve süreler | |

SQLite ayarları: `WAL` (okuyucular yazarı beklemez), `synchronous=NORMAL`, `busy_timeout`. Para birimi her yerde tamsayı kuruş olarak tutulur (MySQL'de `BIGINT` ya da `DECIMAL(12,2)`).

## Testler

`npm test` 25 test çalıştırır:
- **Fiyat motoru:** her kural, sınır durumları, ve 20.000 rastgele senaryoda "tabanın altına inmez, tavanı aşmaz" değişmezlerinin kontrolü.
- **Entegrasyon:** paketleme (2500 kalem → 1000/1000/500), doğru URL, başlık ve gövde, 429 durumunda `Retry-After`'a uyma, 4xx durumunda yeniden denememe. Bunlar sahte saatle test edilir, testler gerçek zamanda beklemez.
- **Worker işi:** paralel sonuçların tek iş parçacıklı hesapla birebir aynı olması, idempotentlik, iptal edildiğinde yarım yazım kalmaması, outbox'ın hatalı bir sunucuya karşı yeniden denemeyle tamamen boşalması.

`npm run smoke` gerçek Electron penceresini açar, butonlara tıklar, CANLI/DEMO mod geçişini ve sırların maskelendiğini doğrular.

## Sürüm yayınlama ve otomatik güncelleme

1. Etiket atıp gönderin:
   ```bash
   git tag v0.2.0
   git push origin v0.2.0
   ```
2. [`release.yml`](.github/workflows/release.yml) önce testleri çalıştırır, sonra Windows (NSIS), macOS (DMG) ve Linux (AppImage) için derleyip GitHub Release'e yükler.
3. Kurulu uygulama açılışta `electron-updater` ile yeni sürümü bulur, arka planda indirir ve kapanışta kurar. Bu süreç canlı logda görünür.

Her push ve PR'da [`ci.yml`](.github/workflows/ci.yml) üç işletim sisteminde testleri, hız testini ve Electron duman testini çalıştırır (Linux'ta `xvfb` ile).

> macOS'ta otomatik güncelleme için uygulamanın imzalanmış olması gerekir (`CSC_LINK`, `APPLE_ID` gizli değişkenleri). İmzasız derleme kurulur ve çalışır, ancak kendini güncelleyemez.

## Proje yapısı

```
src/
  core/          pricingEngine.js · repriceWorker.js · repriceJob.js
  db/            schema.js · database.js · repository.js · seed.js
  integrations/  rateLimiter.js · http.js · baseAdapter.js · trendyol.js · hepsiburada.js
                 mockMarketplace.js · syncService.js
  main/          main.js · preload.js · credentials.js · updater.js · smoke.js
  renderer/      index.html · styles.css · app.js
scripts/         benchmark.js · smoke.js · ensure-electron.js
test/            pricingEngine · integrations · repriceJob
```

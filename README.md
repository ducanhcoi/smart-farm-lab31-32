# SMART FARM + ADVERTISING MANAGEMENT — Lab 3.1 + Lab 3.2

Bản nâng cấp từ website SMART FARM Lab 3.1: bổ sung đăng nhập, phân quyền Admin/User, quản lý tài khoản, quản lý nội dung quảng cáo và firmware ESP32 hỗ trợ hai OLED.

## 1. Các chức năng

### Lab 3.1 — SMART FARM
- Theo dõi nhiệt độ và độ ẩm không khí từ DHT22.
- Theo dõi độ ẩm đất bằng biến trở mô phỏng.
- Theo dõi ánh sáng từ LDR.
- Đo khoảng cách bằng HC-SR04.
- Hiển thị dữ liệu trên OLED địa chỉ `0x3C`.
- Điều khiển bơm, quạt, đèn ở chế độ AUTO/MANUAL.
- Biểu đồ lịch sử cảm biến trên website.

### Lab 3.2 — Quản lý bảng quảng cáo
- Đăng nhập Admin và User.
- Admin tạo tài khoản, khóa/mở tài khoản, đặt lại mật khẩu.
- Admin cấp hoặc thu hồi quyền quản lý bảng quảng cáo cho User.
- User chỉ sửa nội dung của bảng được cấp.
- Cập nhật nội dung từ điện thoại hoặc máy tính qua website.
- Điều chỉnh tốc độ, cỡ chữ, độ sáng, chạy chữ và bật/tắt màn hình.
- Nội dung quảng cáo được lưu trong SQLite và đồng bộ tới ESP32 qua MQTT.
- OLED địa chỉ `0x3D` hiển thị quảng cáo; OLED `0x3C` vẫn hiển thị SMART FARM.

## 2. Tài khoản dùng thử

| Vai trò | Tên đăng nhập | Mật khẩu ban đầu |
|---|---|---|
| Admin | `admin` | `Admin@12345` |
| User | `demo` | `Demo@12345` |

Đổi mật khẩu sau khi đăng nhập bằng nút bánh răng cạnh tên tài khoản. Admin có thể tạo tài khoản User khác và cấp bảng quảng cáo trong mục **Quản lý người dùng**.

Bảng quảng cáo demo được tạo sẵn:
- Mã: `FARM-AD-01`
- Màn hình: OLED SSD1306 `0x3D`
- Tài khoản demo ban đầu được cấp quyền quản lý bảng này.

## 3. Chạy website trên Windows

Yêu cầu Node.js LTS (khuyến nghị Node.js 20 hoặc 22).

1. Giải nén ZIP.
2. Mở Terminal/CMD tại thư mục có file `package.json`.
3. Cài thư viện:
   ```bash
   npm install
   ```
4. Khởi động website:
   ```bash
   npm start
   ```
5. Mở trình duyệt tại `http://localhost:3000`.

Cách đơn giản hơn: nhấp đúp `start-website.bat`; file sẽ tự chạy `npm install` ở lần đầu rồi khởi động website.

Giữ cửa sổ Terminal chạy trong lúc sử dụng website. Khi muốn truy cập từ điện thoại cùng mạng Wi-Fi với máy tính, thay `localhost` bằng địa chỉ IPv4 của máy tính, ví dụ `http://192.168.1.10:3000`. Cần cho phép Node.js qua Windows Firewall.

## 4. Cập nhật firmware trên Wokwi

Trong Wokwi, giữ nguyên `diagram.json` hiện tại nếu nó có đúng các kết nối dưới đây. Mở `firmware/smart_farm_lab31.ino`, chép toàn bộ nội dung vào `sketch.ino`; tạo `libraries.txt` và chép nội dung từ `firmware/libraries.txt`.

| Thiết bị | GPIO / địa chỉ |
|---|---|
| DHT22 DATA | GPIO4 |
| LDR AO | GPIO34 |
| Biến trở SIG | GPIO35 |
| Relay bơm / quạt / đèn | GPIO26 / GPIO27 / GPIO25 |
| HC-SR04 TRIG / ECHO | GPIO32 / GPIO33 |
| Cả hai OLED SDA / SCL | GPIO21 / GPIO22 |
| OLED SMART FARM | I2C `0x3C` |
| OLED quảng cáo | I2C `0x3D` |

**Lưu ý:** hai OLED dùng chung SDA/SCL nhưng bắt buộc có địa chỉ I2C khác nhau. Firmware mới tương thích sơ đồ hai OLED bạn đã gửi.

## 5. MQTT phải khớp giữa website và firmware

Mặc định cả hai phía dùng broker demo `broker.emqx.io:1883` và topic base:

`smartfarm/lab31/esp32-a7c91f`

- Telemetry ESP32 → website: `smartfarm/lab31/esp32-a7c91f/telemetry`
- Command website → ESP32: `smartfarm/lab31/esp32-a7c91f/command`

Không dùng Access Token ThingsBoard trong bản này. Firmware đã bỏ cấu hình ThingsBoard và dùng đúng topic của website.

## 6. Trình tự chạy đề xuất

1. Chạy website bằng `npm start`.
2. Đăng nhập website bằng `admin / Admin@12345` hoặc `demo / Demo@12345`.
3. Chạy mô phỏng Wokwi với firmware mới.
4. Mở Serial Monitor, kiểm tra Wi-Fi và MQTT hiển thị `OK`.
5. Đăng nhập User `demo`, vào **Quản lý quảng cáo**, đổi nội dung rồi nhấn **Lưu và gửi đến ESP32**.
6. Quan sát OLED `0x3D`. OLED `0x3C` tiếp tục hiển thị thông số SMART FARM.
7. Đăng nhập Admin để tạo User và cấp bảng quảng cáo trong mục **Quản lý người dùng**.

## 7. Ngưỡng AUTO mặc định

- Bơm bật khi độ ẩm đất dưới 30%; tắt khi đạt 60% trở lên.
- Quạt bật khi nhiệt độ đạt 32°C; tắt khi giảm xuống 29°C hoặc thấp hơn.
- Đèn bật khi độ sáng dưới 30%; tắt khi đạt 45% trở lên.

Quy đổi độ ẩm đất trong firmware này: ADC 0 → 0%, ADC 4095 → 100%. Điều chỉnh biến trở trong Wokwi để kiểm tra giá trị ADC.

## 8. Dữ liệu và giới hạn bản mô phỏng

- Tài khoản, mật khẩu đã băm, phân công bảng quảng cáo và nội dung quảng cáo được lưu trong `data/smartfarm.sqlite`.
- Lịch sử biểu đồ giữ tối đa 180 mẫu trong RAM; khởi động lại Node.js sẽ xóa lịch sử biểu đồ.
- Chart.js tải từ CDN nên trình duyệt cần Internet.
- MQTT broker EMQX công khai, không có xác thực trong cấu hình demo. Topic có thể bị người khác quan sát hoặc gửi lệnh. Chỉ dùng cho bài thực hành Wokwi; không dùng broker công khai này để điều khiển thiết bị thật hoặc truyền dữ liệu riêng tư.
- Tài khoản website bảo vệ giao diện/API, nhưng không biến broker MQTT công khai thành kênh an toàn. Khi triển khai thật cần broker riêng có TLS, tài khoản MQTT/ACL theo thiết bị, HTTPS và cấu hình session secret an toàn.
- Firmware OLED SSD1306 chuyển tiếng Việt có dấu thành ký tự ASCII không dấu do font mặc định của thư viện không hỗ trợ đầy đủ dấu tiếng Việt.

## 9. Nếu không kết nối được

- Kiểm tra website có in `Đã kết nối MQTT: mqtt://broker.emqx.io:1883` trong Terminal hay không.
- Kiểm tra Serial Monitor Wokwi có in `[MQTT] Ket noi broker.emqx.io:1883 ... OK` hay không.
- Kiểm tra Wokwi và `server.js` đang dùng đúng topic base nêu ở mục 5.
- Không chạy đồng thời firmware ThingsBoard cũ và firmware MQTT EMQX mới trong cùng dự án.
- Nếu vừa thay đổi mã hoặc topic, dừng mô phỏng và chạy lại Wokwi.

## 10. Triển khai Application Server lên Railway

Xem hướng dẫn chi tiết tại `DEPLOY_RAILWAY.md`. Bản triển khai này hỗ trợ biến `DB_DIR`, lưu session vào SQLite, bật cookie bảo mật khi `NODE_ENV=production` và lắng nghe trên `0.0.0.0` để nhận lưu lượng từ nền tảng hosting.

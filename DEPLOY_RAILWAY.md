# Triển khai SMART FARM + Lab 3.2 lên Railway

## Vì sao dùng Railway?

Ứng dụng là Node.js/Express, cần chạy liên tục để giữ kết nối MQTT và cần lưu SQLite. Railway hỗ trợ dịch vụ Node.js, biến môi trường, domain HTTPS và Volume lưu dữ liệu bền vững.

## 1. Chuẩn bị mã nguồn

1. Giải nén ZIP.
2. Mở thư mục `smart_farm_lab31_website` (thư mục có `package.json`).
3. Tạo một GitHub repository mới, nên để **Private**.
4. Upload nội dung bên trong thư mục này lên repository. Không upload `node_modules`, `.env` hoặc file database cá nhân. `.gitignore` đã loại trừ các mục này.

## 2. Tạo dịch vụ Railway

1. Đăng nhập Railway và liên kết GitHub.
2. Chọn **New Project → Deploy from GitHub Repo**.
3. Chọn repository vừa tạo.
4. Railway nhận diện `package.json` và lệnh `npm start`. Nếu cần nhập thủ công:
   - Build Command: `npm install`
   - Start Command: `npm start`
5. Chờ lần deploy đầu tiên hoàn tất và mở Deploy Logs để kiểm tra lỗi.

## 3. Tạo Volume giữ SQLite

1. Trong project Railway, tạo một Volume và gắn vào service Node.js.
2. Đặt **Mount Path** chính xác là `/app/data`.
3. Trong Variables, đặt `DB_DIR=/app/data`.

Ứng dụng ghi database tại `DB_DIR/smartfarm.sqlite`, vì thế Volume này giữ tài khoản, phân quyền và nội dung quảng cáo qua lần restart/redeploy.

## 4. Cấu hình Variables

Trong tab **Variables** của service, tạo các biến:

```env
NODE_ENV=production
DB_DIR=/app/data
MQTT_URL=mqtt://broker.emqx.io:1883
MQTT_TOPIC_BASE=smartfarm/lab31/esp32-a7c91f
SESSION_SECRET=PASTE_RANDOM_SECRET_HERE
```

Tạo secret ngẫu nhiên trên máy tính có Node.js bằng lệnh:

```bash
node -e "console.log(require('crypto').randomBytes(48).toString('hex'))"
```

Copy kết quả vào `SESSION_SECRET`. Không đưa secret vào GitHub hoặc gửi trong ảnh chụp màn hình.

Không cần tự đặt `PORT`; Railway cấp biến `PORT` cho service. Ứng dụng đã lắng nghe trên `0.0.0.0`.

## 5. Tạo địa chỉ công khai

1. Mở service → **Settings**.
2. Tìm **Networking → Public Networking**.
3. Chọn **Generate Domain**.
4. Mở domain HTTPS Railway cấp.

## 6. Kiểm tra sau triển khai

Mở lần lượt:

- `https://TEN-MIEN.up.railway.app/` — trang đăng nhập.
- `https://TEN-MIEN.up.railway.app/api/health` — kiểm tra server và trạng thái MQTT.

Đăng nhập lần đầu bằng tài khoản được tạo khi database mới khởi tạo:

- Admin: `admin` / `Admin@12345`
- User: `demo` / `Demo@12345`

Đổi mật khẩu Admin ngay sau khi kiểm tra. Tài khoản mặc định chỉ được seed khi database chưa có user nào. Nếu Volume đã chứa database, việc redeploy không tạo lại mật khẩu mặc định.

## 7. Kết nối Wokwi

Firmware Wokwi phải dùng cùng broker và topic base:

- Host: `broker.emqx.io`
- Port: `1883`
- Telemetry: `smartfarm/lab31/esp32-a7c91f/telemetry`
- Command: `smartfarm/lab31/esp32-a7c91f/command`

Chạy Wokwi sau khi server deploy. Trong Serial Monitor cần thấy MQTT kết nối thành công. `/api/health` cần trả `mqttConnected: true`; khi ESP32 gửi telemetry, `esp32Online` cần chuyển thành `true`.

## 8. Lưu ý

- Railway Free có giới hạn và ứng dụng có thể ngủ khi nhàn rỗi. Với buổi demo cần MQTT chạy ổn định, cân nhắc Hobby. Kiểm tra trang Pricing trước khi xác nhận thanh toán.
- Broker `broker.emqx.io:1883` là broker công khai không xác thực trong cấu hình lab. Topic có thể bị người khác đọc/gửi lệnh. Chỉ dùng cho Wokwi/demo. Không dùng để điều khiển thiết bị thật.
- Website có HTTPS do Railway cấp; nhưng MQTT công khai vẫn không được mã hóa/xác thực trong cấu hình này.
- Không xóa Volume nếu muốn giữ database.
- File lịch sử biểu đồ hiện giữ trong RAM và sẽ mất khi service restart; tài khoản và quảng cáo nằm trong SQLite Volume.

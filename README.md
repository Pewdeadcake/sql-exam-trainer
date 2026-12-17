# FTU DBMS • SQL Exam Trainer (Static Edition)

Ứng dụng luyện thi SQL theo phong cách Moodle CodeRunner chạy **100% trực tiếp trên trình duyệt** bằng SQLite WebAssembly (`sql.js`) — không cần backend server.

## Tính năng chính
- **Ngân hàng 3.600 câu hỏi SQL** xây dựng trên 3 database chuẩn hóa từ bộ AdventureWorks `.bak`:
  - `AdventureWorksDW2019` (1.580 câu • 43.9%)
  - `adventureworks` (`SalesLT_*` • 1.550 câu • 43.1%)
  - `AdventureWorksDW2020` (gồm `DimEmployeeSalesTerritory` • 470 câu • 13.1%)
  - **Tỉ trọng JOIN 36.0%** (1.296 câu `INNER JOIN`, `Multi-Table JOIN`, `LEFT JOIN`, `SELF JOIN`).
- **Chế độ thi 15 câu • 45 phút (kèm mục riêng Mock Test 1):**
  - **Luyện đề ngẫu nhiên:** Mỗi lần tải lại hoặc nhấn **Đề mới** bốc ngẫu nhiên 15 câu cân đối 3 database và đa dạng chủ đề.
  - **Mock Test 1 (15 câu cố định):** Bộ đề Mock Test 1 đầy đủ trên `adventureworks` (`SalesLT_*`, gồm 3 câu BONUS Window Functions `LAG`, `AVG() OVER()`, `RANK()`), làm xong có nút **Làm lại cả đề Mock Test 1**.
  - Đếm ngược `45:00` (tự động nộp bài khi hết giờ).
  - **Chế độ trừ điểm Moodle `(penalty regime: 33.3, 66.7, ... %)`**: `1.00 → 0.67 → 0.33 → 0.00` cho mỗi câu khi nhấn `Check` sai.
  - **Chẩn đoán lỗi tiếng Việt chi tiết**: kiểm tra cú pháp, gợi ý sửa lỗi T-SQL (`SELECT TOP`, `ISNULL`, `YEAR`, `GETDATE`, ...), gợi ý tên bảng/cột gần nhất, lệch số cột/số dòng, sai `ORDER BY`, sai từng ô giá trị `Expected | Got`.
  - **Nộp bài (Submit)** chấm tổng điểm trên thang `10.00` (làm đúng đủ 10/15 câu là đạt tối đa `10.00`, làm 11+ câu vẫn giữ tối đa `10.00` trừ khi bị dính penalty), kèm tổng thời gian làm bài và bảng phân tích theo từng câu & chủ đề.

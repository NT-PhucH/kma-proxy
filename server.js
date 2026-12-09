const express = require('express');
const app = express();

// Bắt buộc parse cả json và text/plain vì Flutter gửi body dạng text/plain
app.use(express.json());
app.use(express.text({ type: '*/*' }));

app.post('/api/get-user-info-schedule', async (req, res) => {
  try {
    // Parse body dù app gửi dưới dạng text/plain hay application/json
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { username, password } = body || {};

    console.log(`[LOGIN] Nhận request từ user: ${username}`);

    if (!username || !password) {
      return res.status(200).json({
        code: 400,
        message: 'Thiếu tài khoản hoặc mật khẩu',
        data: null,
      });
    }

    // =========================================================================
    // TODO: Thay đoạn dữ liệu mẫu bên dưới bằng hàm đăng nhập qldt.actvn.edu.vn
    // Nếu sai tài khoản/mật khẩu, trả về:
    // return res.status(200).json({ code: 401, message: "Đăng nhập thất bại", data: null });
    // =========================================================================

    const responseData = {
      studentInfo: {
        displayName: 'Nguyễn Trọng Phúc',
        studentCode: username,
        gender: 'Nam',
        birthday: '01/01/2005',
      },
      studentSchedule: [
        {
          day: '10/12/2026',          // Định dạng ngày (nếu lệch sẽ kiểm tra thêm date_time_format.dart)
          subjectCode: 'AT101',
          subjectName: 'An toàn mạng máy tính',
          className: 'AT20A',
          teacher: 'Nguyễn Văn A',
          lesson: '1,2,3',           // Các tiết học trong buổi
          room: '301-TA2',
        },
      ],
    };

    return res.status(200).json({
      code: 200,
      message: 'Success',
      data: responseData,
    });
  } catch (err) {
    console.error('[ERROR]', err);
    return res.status(200).json({
      code: 500,
      message: 'Lỗi xử lý trên server trung gian',
      data: null,
    });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`KMA Schedule Proxy đang chạy tại port ${PORT}`);
});
const express = require('express');
const axios = require('axios');
const cheerio = require('cheerio');
const crypto = require('crypto');

const app = express();
app.use(express.json());
app.use(express.text({ type: '*/*' }));

const PORTAL_BASE_URL = 'https://qldt.actvn.edu.vn/CMCSoft.IU.Web.info/';
const PORTAL_LOGIN_URL = `${PORTAL_BASE_URL}Login.aspx`;
const PORTAL_TIMETABLE_URL = `${PORTAL_BASE_URL}Reports/Form/StudentTimeTable.aspx`;

const md5 = (str) => crypto.createHash('md5').update(str, 'utf8').digest('hex');
const isMd5Hex = (str) => /^[a-f0-9]{32}$/i.test(str);
const pad2 = (n) => String(n).padStart(2, '0');
const formatDateVN = (d) => `${pad2(d.getDate())}/${pad2(d.getMonth() + 1)}/${d.getFullYear()}`;

function parseDateVN(str) {
  const [dd, mm, yyyy] = str.split('/').map(Number);
  return new Date(yyyy, mm - 1, dd);
}

function mergeCookies(oldCookie, setCookieHeaders) {
  const jar = {};
  if (oldCookie) {
    oldCookie.split(';').forEach((part) => {
      const [k, ...v] = part.trim().split('=');
      if (k) jar[k] = v.join('=');
    });
  }
  (setCookieHeaders || []).forEach((h) => {
    const [pair] = h.split(';');
    const [k, ...v] = pair.trim().split('=');
    if (k) jar[k] = v.join('=');
  });
  return Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
}

// Tự xử lý redirect để giữ nguyên Set-Cookie (.ASPXAUTH) qua các bước 302
async function requestFollowCookies(client, method, url, { data, headers = {}, cookie = '' } = {}) {
  let currentUrl = url;
  let currentMethod = method.toUpperCase();
  let currentData = data;
  let currentCookie = cookie;
  const reqHeaders = { ...headers };

  for (let i = 0; i < 8; i++) {
    const res = await client.request({
      method: currentMethod,
      url: currentUrl,
      data: currentData,
      maxRedirects: 0,
      headers: {
        ...reqHeaders,
        ...(currentCookie ? { Cookie: currentCookie } : {}),
      },
    });

    currentCookie = mergeCookies(currentCookie, res.headers['set-cookie']);

    if ([301, 302, 303, 307, 308].includes(res.status) && res.headers.location) {
      currentUrl = new URL(res.headers.location, currentUrl).toString();
      if ([301, 302, 303].includes(res.status)) {
        currentMethod = 'GET';
        currentData = undefined;
        delete reqHeaders['Content-Type'];
      }
      continue;
    }

    return { res, finalUrl: currentUrl, cookie: currentCookie };
  }

  throw new Error('Quá số lần chuyển hướng tối đa');
}

function parseGridRegistered(html) {
  const $ = cheerio.load(html);
  const schedules = [];

  $('#gridRegistered tr').each((i, tr) => {
    if (i === 0) return;
    const tds = $(tr).find('td');
    if (tds.length < 6) return;

    const className = $(tds[1]).text().trim();
    const subjectCode = $(tds[2]).text().trim();
    if (!className || !subjectCode) return;

    const subjectName = className.split('-')[0].trim() || className;
    const timeText = ($(tds[3]).html() || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '');
    const roomText = ($(tds[4]).html() || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
    const teacher = $(tds[5]).text().replace(/\s+/g, ' ').trim();

    const roomMap = {};
    roomText.split('\n').forEach((line) => {
      const m = line.trim().match(/^\((\d+)\)\s*(.+)$/);
      if (m) roomMap[m[1]] = m[2].trim();
    });
    const defaultRoom = roomText.replace(/\s+/g, ' ').trim();

    let currentRange = null;
    let currentIndex = null;

    timeText.split('\n').forEach((rawLine) => {
      const line = rawLine.trim();
      if (!line) return;

      const rangeMatch = line.match(/Từ\s+(\d{2}\/\d{2}\/\d{4})\s+đến\s+(\d{2}\/\d{2}\/\d{4})(?:.*?\((\d+)\))?/i);
      if (rangeMatch) {
        currentRange = {
          start: parseDateVN(rangeMatch[1]),
          end: parseDateVN(rangeMatch[2]),
        };
        currentIndex = rangeMatch[3] || null;
        return;
      }

      if (!currentRange) return;

      const slotMatch = line.match(/(?:Thứ\s*(\d)|Chủ\s*nhật)\s+tiết\s+([\d,]+)/i);
      if (!slotMatch) return;

      const targetDow = slotMatch[1] ? Number(slotMatch[1]) - 1 : 0;
      const lesson = slotMatch[2].trim();
      const room = (currentIndex && roomMap[currentIndex]) ? roomMap[currentIndex] : defaultRoom;

      const cur = new Date(currentRange.start);
      while (cur <= currentRange.end) {
        if (cur.getDay() === targetDow) {
          schedules.push({
            day: formatDateVN(cur),
            subjectCode,
            subjectName,
            className,
            teacher,
            lesson,
            room,
          });
        }
        cur.setDate(cur.getDate() + 1);
      }
    });
  });

  return schedules;
}

async function attemptPortalLogin(client, username, passwordValue) {
  // 1. GET trang Login để lấy cookie phiên và các trường ASP.NET (__VIEWSTATE, __EVENTVALIDATION, ...)
  const step1 = await requestFollowCookies(client, 'GET', PORTAL_LOGIN_URL);
  const loginUrl = step1.finalUrl;
  let cookie = step1.cookie;

  const $login = cheerio.load(step1.res.data);
  const form = new URLSearchParams();
  $login('input[type="hidden"]').each((_, el) => {
    const name = $login(el).attr('name');
    if (name) form.set(name, $login(el).attr('value') || '');
  });
  $login('select').each((_, el) => {
    const name = $login(el).attr('name');
    if (!name) return;
    const selectedVal = $login(el).find('option[selected]').attr('value')
      ?? $login(el).find('option').first().attr('value')
      ?? '';
    form.set(name, selectedVal);
  });

  const btnSubmitVal = $login('input[name="btnSubmit"]').attr('value') || 'Đăng nhập';
  form.set('txtUserName', username.trim().toUpperCase());
  form.set('txtPassword', passwordValue);
  form.set('btnSubmit', btnSubmitVal);

  const s1Status = step1.res.status;
  const hasVS = form.has('__VIEWSTATE') && form.get('__VIEWSTATE').length > 0;

  // 2. POST đăng nhập (giữ nguyên cookie khi redirect sang Home.aspx)
  const step2 = await requestFollowCookies(client, 'POST', loginUrl, {
    data: form.toString(),
    cookie,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Origin: new URL(loginUrl).origin,
      Referer: loginUrl,
    },
  });

  cookie = step2.cookie;
  const s2Status = step2.res.status;
  const afterLoginUrl = step2.finalUrl;
  const $home = cheerio.load(step2.res.data);
  const errMsg = $home('#lblErrorInfo').text().trim();
  const ok = !errMsg && !afterLoginUrl.toLowerCase().includes('login.aspx');
  const title = $home('title').text().replace(/\s+/g, ' ').trim();
  const snippet = ok ? '' : $home('body').text().replace(/\s+/g, ' ').trim().slice(0, 180);

  return { ok, errMsg, afterLoginUrl, cookie, $home, s1Status, s2Status, hasVS, title, snippet };
}

async function fetchKmaSchedule(username, password) {
  const client = axios.create({
    timeout: 20000,
    headers: {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/125.0.0.0 Safari/537.36',
    },
    validateStatus: () => true,
  });

  const rawPassword = String(password);
  const alreadyMd5 = isMd5Hex(rawPassword);

  // Cổng qldt.actvn.edu.vn băm MD5 ở client (onblur="md5(this);").
  // Nếu client (app KIT) đã gửi sẵn chuỗi MD5 32 ký tự hex thì gửi thẳng để tránh bị băm 2 lần (double-MD5).
  const candidates = alreadyMd5
    ? [rawPassword.toLowerCase(), md5(rawPassword)]
    : [md5(rawPassword)];

  let loginRes = null;
  for (let i = 0; i < candidates.length; i++) {
    loginRes = await attemptPortalLogin(client, username, candidates[i]);
    console.log(
      `[DEBUG] attempt=${i + 1}/${candidates.length} | s1=${loginRes.s1Status} | hasVS=${loginRes.hasVS} | s2=${loginRes.s2Status} | pwdLen=${rawPassword.length} | alreadyMd5=${alreadyMd5} | finalUrl=${loginRes.afterLoginUrl} | errMsg="${loginRes.errMsg}" | title="${loginRes.title}"`
    );
    if (!loginRes.ok && loginRes.snippet) {
      console.log(`[DEBUG BODY] ${loginRes.snippet}`);
    }
    if (loginRes.ok) break;
  }

  if (!loginRes || !loginRes.ok) {
    return { ok: false, message: (loginRes && loginRes.errMsg) || 'Sai tài khoản hoặc mật khẩu' };
  }

  const { $home, afterLoginUrl, cookie } = loginRes;
  const rawFullName = $home('#PageHeader1_lblUserFullName').text().trim();
  const displayName = rawFullName.replace(/\(.*?\)/g, '').trim() || username.toUpperCase();

  // 3. Tải trang Thời khóa biểu (dùng URL gốc của cổng để tránh bị lệch path khi login redirect vào StudyRegister/)
  const step3 = await requestFollowCookies(client, 'GET', PORTAL_TIMETABLE_URL, { cookie });
  const studentSchedule = parseGridRegistered(step3.res.data);

  return {
    ok: true,
    data: {
      studentInfo: {
        displayName,
        studentCode: username.trim().toUpperCase(),
        gender: '',
        birthday: '',
      },
      studentSchedule,
    },
  };
}

app.post('/api/get-user-info-schedule', async (req, res) => {
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body;
    const { username, password } = body || {};

    console.log(`[LOGIN] User: ${username}`);
    if (!username || !password) {
      return res.status(200).json({ code: 400, message: 'Thiếu tài khoản hoặc mật khẩu', data: null });
    }

    const result = await fetchKmaSchedule(username, password);
    if (!result.ok) {
      console.log(`[LOGIN FAIL] ${username}: ${result.message}`);
      return res.status(200).json({ code: 401, message: result.message, data: null });
    }

    console.log(`[LOGIN OK] ${username} -> ${result.data.studentSchedule.length} buổi học`);
    return res.status(200).json({
      code: 200,
      message: 'Success',
      data: result.data,
    });
  } catch (err) {
    console.error('[ERROR]', err.message);
    return res.status(200).json({ code: 500, message: 'Không thể kết nối tới cổng đào tạo', data: null });
  }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => console.log(`KMA Schedule Proxy đang chạy tại port ${PORT}`));
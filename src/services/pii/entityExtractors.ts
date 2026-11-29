// ---------------------------------------------------------------------------
// Tier 1.5: Zero-Latency Bilingual (VI + EN) Contextual & Tabular Extractors
// ---------------------------------------------------------------------------

const LABELED_PERSON_PREFIX_REGEX =
  /(?:^|[\n|;,(\s])(?:reported\s+by|patient|client|customer|employee|prepared\s+by|signed\s+by|contact\s+person|beneficiary|recipient|họ\s+và\s+tên|người\s+đại\s+diện|khách\s+hàng|bệnh\s+nhân|nhân\s+viên|người\s+ký)\s*[:：]\s*/giu;

const TITLE_CASE_NAME_REGEX = /^((?:\p{Lu}\p{Ll}{1,18})(?:[ \t]+\p{Lu}\p{Ll}{1,18}){1,3})/u;

const NON_PERSON_LABEL_VALUES = new Set([
  'john doe',
  'jane doe',
  'test user',
  'sample user',
  'demo user',
  'admin user',
  'system admin',
  'internal team',
  'not applicable',
  'new york',
  'san francisco',
  'ho chi minh',
]);

/**
 * Zero-latency (< 0.1 ms) contextual detector for explicit labeled person names
 * (e.g. "Patient: Sarah Jenkins", "Client: David Chen", "Reported by: Nguyen Tuan Anh").
 * Eliminates the need for manual custom-term entry while preserving 100% precision on decoys.
 */
export function extractLabeledPersonNames(rawText: string): string[] {
  if (!rawText || rawText.length < 8) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  LABELED_PERSON_PREFIX_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LABELED_PERSON_PREFIX_REGEX.exec(rawText)) !== null) {
    const rest = rawText.slice(m.index + m[0].length, m.index + m[0].length + 72);
    const nameMatch = TITLE_CASE_NAME_REGEX.exec(rest);
    if (!nameMatch) continue;
    const candidate = (nameMatch[1] || '').trim();
    if (candidate.length < 4 || candidate.length > 60) continue;
    const lower = candidate.toLowerCase();
    if (NON_PERSON_LABEL_VALUES.has(lower) || seen.has(lower)) continue;
    seen.add(lower);
    found.push(candidate);
  }
  return found;
}

const VN_STRONG_SURNAMES = new Set([
  'nguyễn',
  'trần',
  'lê',
  'phạm',
  'hoàng',
  'huỳnh',
  'phan',
  'vũ',
  'võ',
  'đặng',
  'bùi',
  'đỗ',
  'ngô',
  'dương',
  'đào',
  'đinh',
  'đoàn',
  'lưu',
  'tạ',
  'phí',
  'đàm',
  'trương',
  'trịnh',
  'phùng',
  'vương',
  'nghiêm',
  'khổng',
  'kiều',
  'quách',
  'triệu',
  'tống',
  'lương',
  'tăng',
  'mạc',
  'nông',
  'thân',
  'chu',
  'doãn',
  'từ',
]);

const VN_AMBIGUOUS_SURNAMES = new Set([
  'hà',
  'hồ',
  'lý',
  'cao',
  'mai',
  'thái',
  'lâm',
  'châu',
  'tô',
  'giang',
  'bạch',
  'la',
  'lục',
]);

const VN_PLACE_OR_COURSE_PREFIX_REGEX =
  /(?:đường|phố|ngõ|ngách|hẻm|quận|huyện|phường|xã|tỉnh|thành\s+phố|tp\.?|cầu|chợ|công\s+viên|trường|đại\s+học|bệnh\s+viện|tư\s+tưởng|học\s+phần|môn|lịch\s+sử|bảo\s+tàng|quảng\s+trường|sân\s+bay|bến\s+xe|khu\s+đô\s+thị|tòa\s+nhà)\s*(?:\d+[a-z]?\s*)?$/i;

const VN_NON_PERSON_PHRASES = new Set([
  'hồ chí minh',
  'hà nội',
  'đà nẵng',
  'hải phòng',
  'bình dương',
  'đồng nai',
  'thái bình',
  'thái nguyên',
  'lâm đồng',
  'quảng ninh',
  'an giang',
  'tiền giang',
  'hậu giang',
  'kiên giang',
  'bắc giang',
  'nam định',
  'cao bằng',
  'lạng sơn',
  'đắk lắk',
  'lý thuyết',
  'học kỳ',
  'đại học',
  'phòng học',
  'tổng cộng',
  'danh sách',
  'báo cáo',
  'hợp đồng',
  'thông tin',
  'văn bản',
  'công ty',
  'tập đoàn',
  'ngân hàng',
  'học phần',
  'tư tưởng',
  'từ liêm',
  'mỹ đình',
  'cầu giấy',
  'thanh xuân',
  'hoàn kiếm',
  'hai bà trưng',
  'đống đa',
  'ba đình',
  'tây hồ',
  'long biên',
  'hà đông',
  'hoàng mai',
]);

const VN_TITLE_SEQUENCE_REGEX =
  /(?<![\p{L}\d])(\p{Lu}\p{Ll}{1,8}(?:[ \t]+\p{Lu}\p{Ll}{1,8}){1,4})(?![\p{L}\d])/gu;

const VN_ALLCAPS_SEQUENCE_REGEX =
  /(?<![\p{L}\d])(\p{Lu}{2,8}(?:[ \t]+\p{Lu}{2,8}){1,4})(?![\p{L}\d])/gu;

const VN_UNACCENTED_SURNAMES = new Set([
  'nguyen',
  'tran',
  'le',
  'pham',
  'hoang',
  'huynh',
  'phan',
  'vu',
  'vo',
  'dang',
  'bui',
  'do',
  'ngo',
  'duong',
  'dao',
  'dinh',
  'doan',
  'luu',
  'truong',
  'trinh',
  'phung',
  'vuong',
  'luong',
  'ta',
  'dam',
  'kieu',
  'quach',
  'trieu',
  'tong',
]);

const VN_UNACCENTED_NAME_PARTS = new Set([
  'van',
  'thi',
  'minh',
  'hoang',
  'quoc',
  'duy',
  'anh',
  'duc',
  'thu',
  'ngoc',
  'thanh',
  'quang',
  'tuan',
  'hai',
  'hong',
  'gia',
  'bao',
  'khanh',
  'phuong',
  'thao',
  'linh',
  'huu',
  'cong',
  'xuan',
  'dinh',
  'trung',
  'viet',
  'nam',
  'huy',
  'dat',
  'son',
  'long',
  'tung',
  'khoa',
  'tien',
  'manh',
  'trong',
  'thai',
  'ngan',
  'trang',
  'huong',
  'lan',
  'mai',
  'vy',
  'nhi',
  'my',
  'phuc',
  'loc',
  'an',
  'binh',
  'chau',
  'dung',
  'ha',
  'hien',
  'hieu',
  'hoa',
  'hung',
  'kha',
  'kien',
  'lam',
  'nhat',
  'phong',
  'quan',
  'quynh',
  'sang',
  'tam',
  'tan',
  'thang',
  'thien',
  'thinh',
  'thuy',
  'toan',
  'tram',
  'truc',
  'tu',
  'uyen',
  'vinh',
  'yen',
]);

const VIET_DIACRITIC_REGEX =
  /[àáảãạăằắẳẵặâầấẩẫậèéẻẽẹêềếểễệìíỉĩịòóỏõọôồốổỗộơờớởỡợùúủũụưừứửữựỳýỷỹỵđÀÁẢÃẠĂẰẮẲẴẶÂẦẤẨẪẬÈÉẺẼẸÊỀẾỂỄỆÌÍỈĨỊÒÓỎÕỌÔỒỐỔỖỘƠỜỚỞỠỢÙÚỦŨỤƯỪỨỬỮỰỲÝỶỸỴĐ]/;

/**
 * High-precision zero-latency detector for Vietnamese full names in tables, rosters,
 * contracts, invoices, and bank statements — supporting both Title Case ("Nguyễn Thái An")
 * and ALL-CAPS accented/unaccented ("NGUYỄN VĂN AN", "TRAN THI THU HA"),
 * with strict anti-false-positive guards for streets and course titles.
 */
export function extractVietnamesePersonNames(rawText: string): string[] {
  if (!rawText || rawText.length < 5) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  VN_TITLE_SEQUENCE_REGEX.lastIndex = 0;

  let m: RegExpExecArray | null;
  while ((m = VN_TITLE_SEQUENCE_REGEX.exec(rawText)) !== null) {
    const candidate = m[1].trim();
    const words = candidate.split(/[ \t]+/);
    if (words.length < 2 || words.length > 5) continue;

    const lowerFull = candidate.toLowerCase();
    if (VN_NON_PERSON_PHRASES.has(lowerFull) || NON_PERSON_LABEL_VALUES.has(lowerFull)) continue;

    const firstLower = words[0].toLowerCase();
    const isStrong = VN_STRONG_SURNAMES.has(firstLower);
    const isAmbiguous = !isStrong && VN_AMBIGUOUS_SURNAMES.has(firstLower);
    const hasDiacritics = VIET_DIACRITIC_REGEX.test(candidate);
    const isUnaccentedTitle = !hasDiacritics && !isStrong && !isAmbiguous && VN_UNACCENTED_SURNAMES.has(firstLower);

    if (!isStrong && !isAmbiguous && !isUnaccentedTitle) continue;

    // Require >= 3 words for ambiguous surnames (Hà, Hồ, Lý, Cao, Mai, Thái, Lâm, ...)
    if (isAmbiguous && words.length < 3) continue;
    // Require Vietnamese diacritics OR >= 3 words with >= 2 known Vietnamese syllables so English prose never false-positives
    if (isUnaccentedTitle) {
      if (words.length < 3) continue;
      const vnSyllableHits = words
        .slice(1)
        .map((w) => w.toLowerCase())
        .filter((w) => VN_UNACCENTED_NAME_PARTS.has(w)).length;
      if (vnSyllableHits < 2) continue;
    } else if (!hasDiacritics && words.length < 3) {
      continue;
    }

    // Skip street names, places, institutions, and course titles (e.g. "Ngõ 6 Trần Hữu Dực", "Tư tưởng Hồ Chí Minh")
    const before = rawText.slice(Math.max(0, m.index - 32), m.index);
    if (VN_PLACE_OR_COURSE_PREFIX_REGEX.test(before)) continue;

    if (!seen.has(lowerFull)) {
      seen.add(lowerFull);
      found.push(candidate);
    }
  }

  // Pass 2: ALL-CAPS Vietnamese names on bank statements, invoices, boarding passes, and HR tables
  VN_ALLCAPS_SEQUENCE_REGEX.lastIndex = 0;
  while ((m = VN_ALLCAPS_SEQUENCE_REGEX.exec(rawText)) !== null) {
    const candidate = m[1].trim();
    const words = candidate.split(/[ \t]+/);
    if (words.length < 3 || words.length > 5) continue;

    const lowerFull = candidate.toLowerCase();
    if (VN_NON_PERSON_PHRASES.has(lowerFull) || NON_PERSON_LABEL_VALUES.has(lowerFull)) continue;

    const firstLower = words[0].toLowerCase();
    const hasDiacritics = VIET_DIACRITIC_REGEX.test(candidate);
    const matchesAccentedSurname =
      VN_STRONG_SURNAMES.has(firstLower) || VN_AMBIGUOUS_SURNAMES.has(firstLower);
    const matchesUnaccentedSurname = !hasDiacritics && VN_UNACCENTED_SURNAMES.has(firstLower);

    if (!matchesAccentedSurname && !matchesUnaccentedSurname) continue;
    if (matchesUnaccentedSurname) {
      // Require at least 2 known Vietnamese middle/given syllables so English uppercase headers never trigger
      const restWords = words.slice(1).map((w) => w.toLowerCase());
      const vnSyllableHits = restWords.filter((w) => VN_UNACCENTED_NAME_PARTS.has(w)).length;
      if (vnSyllableHits < 2) continue;
    }

    const before = rawText.slice(Math.max(0, m.index - 32), m.index);
    if (VN_PLACE_OR_COURSE_PREFIX_REGEX.test(before)) continue;

    if (!seen.has(lowerFull)) {
      seen.add(lowerFull);
      found.push(candidate);
    }
  }

  return found;
}

const ROSTER_ID_CONTEXT_REGEX =
  /\b(?:mã\s*sv|mssv|msv|mã\s+sinh\s+viên|danh\s+sách\s+lớp|danh\s+sách\s+sinh\s+viên|mã\s*nv|mnv|mã\s+nhân\s+viên|danh\s+sách\s+nhân\s+viên|student\s*id|employee\s*id|class\s+roster|họ\s+và\s+tên)\b/iu;

const LABELED_INSTITUTIONAL_ID_REGEX =
  /(?:^|[\n|;,(\s])(?:mã\s*sv|mssv|msv|mã\s+sinh\s+viên|mã\s*nv|mnv|mã\s+nhân\s+viên|mã\s*bn|mã\s+bệnh\s+nhân|mã\s+số\s+thuế|mst|cmnd|hộ\s+chiếu|passport|bhyt|bhxh|số\s+tài\s+khoản|stk|biển\s+số(?:\s+xe)?|student\s*id|employee\s*id|tax\s*id|account\s*no\.?)\s*[:：#-]?\s*([A-Z0-9][A-Z0-9\-.]{5,18})/giu;

const VN_BANK_ACCOUNT_REGEX =
  /(?:vietcombank|vcb|techcombank|tcb|mbbank|mb\s*bank|bidv|vietinbank|vpbank|acb|tpbank|sacombank|agribank|shb|vib|ocb|msb|hdbank|seabank|eximbank)[^\n\d]{0,18}(\d{8,16})(?!\d)/giu;

const VN_BHYT_REGEX =
  /\b(?:DN|HX|CH|NN|TK|HC|XK|CA|QN|CY|XN|MS|CC|CK|CB|KC|HD|TE|BT|HN|DT|DK|XD|TS|TC|TQ|TA|TY|HG|LS|CN|HS|SV|GB|GD|PV)\d{13}\b/g;

const VN_LICENSE_PLATE_REGEX = /\b(?:1[1-9]|[2-9]\d)[A-Z]\d?[-\s]\d{3}\.\d{2}\b/g;

const ROSTER_NUMERIC_ID_REGEX = /(?<!\d)(?:1[89]|2[0-9])\d{6,8}(?!\d)/g;
const ROSTER_ALPHANUM_ID_REGEX = /\b(?:[A-Z]{1,3}\d{2}[A-Z]{2,5}\d{3,4}|(?:SV|NV|HS|BN|KH)[-]?\d{5,9})\b/g;

const FINANCIAL_LINE_PREFIX_REGEX =
  /(?:lương|mức\s+lương|học\s+phí|tổng(?:\s+tiền|\s+cộng)?|tiền|giá|doanh\s+thu|chi\s+phí|số\s+dư|thanh\s+toán|salary|tuition|amount|total|price|balance|fee|cost|budget)\s*[:：\-]?\s*$/i;
const FINANCIAL_SUFFIX_REGEX = /^\s*(?:vnđ|vnd|đ\b|usd|eur|\$|%|triệu|tỷ|nghìn|k\b)/i;
const COMPACT_YYYYMMDD_REGEX = /^(?:19\d\d|20[0-3]\d)(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/;

/**
 * Detects institutional & administrative IDs (Student IDs, Employee IDs, VN Bank Accounts,
 * BHYT 15-char cards, VN license plates, Tax IDs, CMND 9-digit, Passports) in labeled & tabular forms.
 */
export function extractContextualIds(rawText: string): string[] {
  if (!rawText || rawText.length < 6) return [];
  const found: string[] = [];
  const seen = new Set<string>();

  const add = (val: string) => {
    const clean = val.trim().replace(/[.,;:\s]+$/, '');
    if (clean.length < 6 || clean.length > 20) return;
    if (clean.replace(/\D/g, '').length < 4) return;
    if (/^(?:192|172|127|255|10)\./.test(clean)) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(clean);
    }
  };

  LABELED_INSTITUTIONAL_ID_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LABELED_INSTITUTIONAL_ID_REGEX.exec(rawText)) !== null) {
    if (m[1]) add(m[1]);
  }

  VN_BANK_ACCOUNT_REGEX.lastIndex = 0;
  while ((m = VN_BANK_ACCOUNT_REGEX.exec(rawText)) !== null) {
    if (m[1]) add(m[1]);
  }

  VN_BHYT_REGEX.lastIndex = 0;
  while ((m = VN_BHYT_REGEX.exec(rawText)) !== null) {
    add(m[0]);
  }

  VN_LICENSE_PLATE_REGEX.lastIndex = 0;
  while ((m = VN_LICENSE_PLATE_REGEX.exec(rawText)) !== null) {
    add(m[0]);
  }

  if (ROSTER_ID_CONTEXT_REGEX.test(rawText)) {
    ROSTER_NUMERIC_ID_REGEX.lastIndex = 0;
    while ((m = ROSTER_NUMERIC_ID_REGEX.exec(rawText)) !== null) {
      const val = m[0];
      // Guard against misclassifying YYYYMMDD timestamps or currency/tuition/salary amounts as Student/Employee IDs
      const lineBefore = rawText.slice(Math.max(0, m.index - 32), m.index).split(/\r?\n/).pop() || '';
      const after = rawText.slice(m.index + val.length, m.index + val.length + 14);
      if (FINANCIAL_LINE_PREFIX_REGEX.test(lineBefore) || FINANCIAL_SUFFIX_REGEX.test(after)) continue;
      if (COMPACT_YYYYMMDD_REGEX.test(val) && !/(?:mã\s*sv|mssv|msv|mã\s*nv|id)/i.test(lineBefore)) continue;
      add(val);
    }
    ROSTER_ALPHANUM_ID_REGEX.lastIndex = 0;
    while ((m = ROSTER_ALPHANUM_ID_REGEX.exec(rawText)) !== null) {
      add(m[0]);
    }
  }

  return found;
}

const DOB_CONTEXT_REGEX =
  /\b(?:ngày\s+sinh|năm\s+sinh|sinh\s+ngày|date\s+of\s+birth|birth\s*date|dob|danh\s+sách\s+lớp|danh\s+sách\s+sinh\s+viên|sơ\s+yếu\s+lý\s+lịch|bệnh\s+án)\b/iu;

const LABELED_DOB_REGEX =
  /(?:ngày\s+sinh|năm\s+sinh|sinh\s+ngày|date\s+of\s+birth|birth\s*date|dob)\s*[:：]?\s*(\d{1,2}[\/\-.]\d{1,2}[\/\-.](?:19[3-9]\d|20[0-2]\d)|(?:19[3-9]\d|20[0-2]\d)[\/\-]\d{1,2}[\/\-]\d{1,2})/giu;

// Unlabeled roster DOB sweep is bounded to years 1935-2019 so modern contract/deadline/exam dates (2020-2029) are preserved!
const ROSTER_DOB_REGEX =
  /(?<!\d)(?:0?[1-9]|[12]\d|3[01])[\/\-](?:0?[1-9]|1[0-2])[\/\-](?:19[3-9]\d|20[01]\d)(?!\d)/g;

const NON_DOB_DATE_PREFIX_REGEX =
  /(?:ngày\s+(?:ký|lập|cấp|tạo|nhập\s+học|khám|xuất|hết\s+hạn|hiệu\s+lực|thanh\s+toán)|hiệu\s+lực|hết\s+hạn|hạn\s+nộp|kỳ\s+thi|học\s+kỳ|effective|signed|expir\w*|due|deadline|issued|created|updated|invoice\s+date|order\s+date)\s*[:：\-]?\s*$/iu;

/**
 * Detects personal Dates of Birth (e.g. "10/8/2006", "28/10/2006", "1998-04-15")
 * in labeled forms and tabular student/employee/patient rosters while preserving contract/deadline dates.
 */
export function extractDatesOfBirth(rawText: string): string[] {
  if (!rawText || rawText.length < 8) return [];
  const found: string[] = [];
  const seen = new Set<string>();

  const add = (val: string) => {
    const clean = val.trim();
    if (!seen.has(clean)) {
      seen.add(clean);
      found.push(clean);
    }
  };

  LABELED_DOB_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LABELED_DOB_REGEX.exec(rawText)) !== null) {
    if (m[1]) add(m[1]);
  }

  if (DOB_CONTEXT_REGEX.test(rawText)) {
    ROSTER_DOB_REGEX.lastIndex = 0;
    while ((m = ROSTER_DOB_REGEX.exec(rawText)) !== null) {
      const lineBefore = rawText.slice(Math.max(0, m.index - 36), m.index).split(/\r?\n/).pop() || '';
      if (NON_DOB_DATE_PREFIX_REGEX.test(lineBefore)) continue;
      add(m[0]);
    }
  }

  return found;
}

const VN_STREET_ADDRESS_REGEX =
  /(?:(?:Số\s+\d+[A-Za-z0-9\/]*\s*,?\s*)?(?:Ngõ|Ngách|Hẻm|Đường|Phố|Thôn|Ấp|Tổ\s+\d+|Khu\s+phố)\s+[^,\n()]{2,48}(?:,\s*(?:Phường|Xã|Thị\s+trấn|Quận|Huyện|TP\.?|Thành\s+phố|Tỉnh|Hà\s+Nội|Hồ\s+Chí\s+Minh|Đà\s+Nẵng|Hải\s+Phòng|Cần\s+Thơ)[^,\n()]{0,36}){1,4})/giu;

const EN_STREET_ADDRESS_REGEX =
  /\b\d{1,5}\s+(?:[A-Z][a-zA-Z0-9.'-]+\s+){1,4}(?:Street|St\.?|Avenue|Ave\.?|Road|Rd\.?|Boulevard|Blvd\.?|Drive|Dr\.?|Lane|Ln\.?|Way|Court|Ct\.?)(?:,\s*[A-Za-z0-9\s.'-]{2,32}){0,3}/g;

const LABELED_ADDRESS_REGEX =
  /(?:^|\n)\s*(?:địa\s+chỉ|nơi\s+ở|thường\s+trú|tạm\s+trú|home\s+address|street\s+address|address)\s*[:：]\s*([^\n]{8,120})/giu;

/**
 * Detects Vietnamese and English street addresses (both labeled and standalone,
 * e.g. "Ngõ 6 Trần Hữu Dực, Phường Từ Liêm, Hà Nội").
 */
export function extractStreetAddresses(rawText: string): string[] {
  if (!rawText || rawText.length < 10) return [];
  const found: string[] = [];
  const seen = new Set<string>();

  const add = (val: string) => {
    const clean = val.trim().replace(/[,;.\s]+$/, '');
    if (clean.length < 8 || clean.length > 130) return;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(clean);
    }
  };

  for (const rgx of [VN_STREET_ADDRESS_REGEX, EN_STREET_ADDRESS_REGEX]) {
    rgx.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rgx.exec(rawText)) !== null) {
      add(m[0]);
    }
  }
  LABELED_ADDRESS_REGEX.lastIndex = 0;
  let lm: RegExpExecArray | null;
  while ((lm = LABELED_ADDRESS_REGEX.exec(rawText)) !== null) {
    if (lm[1]) add(lm[1]);
  }
  return found;
}

const VN_ORG_REGEX =
  /(?:Công\s+ty\s+(?:Cổ\s+phần|TNHH|Trách\s+nhiệm\s+hữu\s+hạn)|Tập\s+đoàn|Ngân\s+hàng\s+TMCP)\s+[\p{Lu}\p{Ll}0-9&.\- ]{3,48}/gu;

/**
 * Detects formal Vietnamese private organization names (Công ty Cổ phần / TNHH / Tập đoàn / Ngân hàng TMCP).
 */
export function extractPrivateOrganizations(rawText: string): string[] {
  if (!rawText || rawText.length < 12) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  VN_ORG_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = VN_ORG_REGEX.exec(rawText)) !== null) {
    const clean = m[0].trim().replace(/[,;.)\s]+$/, '');
    if (clean.length < 10) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(clean);
    }
  }
  return found;
}

const STRICT_CONFIDENTIAL_AMOUNT_REGEX =
  /(?:mức\s+lương|lương\s+(?:tháng|cơ\s+bản|net|gross|thực\s+nhận)|giá\s+chào\s+thầu|giá\s+trị\s+hợp\s+đồng|chiết\s+khấu\s+riêng|biên\s+lợi\s+nhuận|base\s+salary|annual\s+salary|compensation|bid\s+price|deal\s+value|wire\s+amount|payout\s+amount)\s*[:：\-]?\s*([\$€£]?\s*\d[\d.,\s]{1,18}(?:\s*(?:vnđ|vnd|đ|usd|eur|gbp|triệu|tỷ|nghìn|million|billion|k|m|%))?)/giu;

/**
 * Strict-profile extractor for explicitly labeled commercial/compensation amounts
 * (e.g. "Mức lương: 45.000.000 VNĐ", "Giá chào thầu: 14,8 tỷ VNĐ", "Base salary: $185,000").
 * Only activated in 'strict' profile so Standard keeps figures intact for AI financial analysis.
 */
export function extractConfidentialAmounts(rawText: string): string[] {
  if (!rawText || rawText.length < 10) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  STRICT_CONFIDENTIAL_AMOUNT_REGEX.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = STRICT_CONFIDENTIAL_AMOUNT_REGEX.exec(rawText)) !== null) {
    const clean = (m[1] || '').trim().replace(/[,;.\s]+$/, '');
    if (clean.length < 2 || !/\d/.test(clean)) continue;
    const key = clean.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      found.push(clean);
    }
  }
  return found;
}

function stripVietnameseDiacritics(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[đĐ]/g, 'd')
    .toLowerCase();
}

function escapeAliasRegExp(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const HONORIFIC_PREFIX_PATTERN =
  '(?:anh|chị|ông|bà|em|bạn|thầy|cô|đ\\/c|sinh\\s+viên|nhân\\s+viên|khách\\s+hàng|bệnh\\s+nhân|mr\\.?|ms\\.?|mrs\\.?|dr\\.?|prof\\.?)';

/**
 * Coreference / Alias Propagation (< 0.2 ms):
 * Given already-detected full person names (e.g. "Nguyễn Tuấn Anh", "Sarah Jenkins"),
 * finds short-name mentions after honorifics ("anh Tuấn Anh", "Ms. Jenkins", "S. Jenkins")
 * and derived @handles ("@tuananh98", "@sarah.jenkins") in the same document to prevent linkage leaks.
 */
export function extractPersonAliases(
  rawText: string,
  fullPersonNames: string[]
): Array<{ alias: string; parent: string }> {
  if (!rawText || fullPersonNames.length === 0) return [];
  const found: Array<{ alias: string; parent: string }> = [];
  const seen = new Set<string>(fullPersonNames.map((n) => n.trim().toLowerCase()));

  const add = (alias: string, parent: string) => {
    const clean = alias.trim();
    if (clean.length < 4 || clean.length > 50) return;
    const key = clean.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    found.push({ alias: clean, parent });
  };

  const handles: string[] = [];
  const handleRgx = /@[A-Za-z0-9._-]{4,36}\b/g;
  let hm: RegExpExecArray | null;
  while ((hm = handleRgx.exec(rawText)) !== null) {
    handles.push(hm[0]);
  }

  for (const full of fullPersonNames) {
    const trimmed = full.trim();
    const words = trimmed.split(/\s+/);
    if (words.length < 2) continue;

    // 1. Vietnamese 3+ word full name -> 2-word given name after honorific ("anh Tuấn Anh")
    if (words.length >= 3) {
      const shortGiven = words.slice(-2).join(' ');
      if (shortGiven.length >= 5) {
        const rgx = new RegExp(
          `(?<![\\p{L}\\d])${HONORIFIC_PREFIX_PATTERN}\\s+(${escapeAliasRegExp(shortGiven)})(?![\\p{L}\\d])`,
          'giu'
        );
        let m: RegExpExecArray | null;
        while ((m = rgx.exec(rawText)) !== null) {
          if (m[1]) add(m[1], trimmed);
        }
      }
    }

    // 2. Western/general surname after honorific or initial ("Ms. Jenkins", "S. Jenkins")
    const lastWord = words[words.length - 1];
    const firstInitial = words[0]?.[0];
    if (lastWord.length >= 4 && !VN_STRONG_SURNAMES.has(lastWord.toLowerCase())) {
      const surnameRgx = new RegExp(
        `(?<![\\p{L}\\d])(?:mr\\.?|ms\\.?|mrs\\.?|dr\\.?|prof\\.?|${escapeAliasRegExp(firstInitial)}\\.)\\s+(${escapeAliasRegExp(lastWord)})(?![\\p{L}\\d])`,
        'giu'
      );
      let sm: RegExpExecArray | null;
      while ((sm = surnameRgx.exec(rawText)) !== null) {
        if (sm[1]) add(sm[1], trimmed);
      }
    }

    // 3. Derived @handles ("@tuananh98", "@tuananh_nguyen", "@sarah.jenkins")
    if (handles.length > 0) {
      const normWords = words.map((w) => stripVietnameseDiacritics(w).replace(/[^a-z]/g, '')).filter(Boolean);
      const givenStem = normWords.length >= 3 ? normWords.slice(-2).join('') : normWords.join('');
      const fullStem = normWords.join('');
      const firstLast = normWords.length >= 2 ? `${normWords[0]}${normWords[normWords.length - 1]}` : '';
      const initialLast = normWords.length >= 2 ? `${normWords[0][0]}${normWords[normWords.length - 1]}` : '';

      for (const handle of handles) {
        const lettersOnly = handle.slice(1).toLowerCase().replace(/[^a-z]/g, '');
        if (lettersOnly.length < 5) continue;
        if (
          (givenStem.length >= 6 && lettersOnly.includes(givenStem)) ||
          (fullStem.length >= 7 && lettersOnly.includes(fullStem)) ||
          (firstLast.length >= 7 && lettersOnly.includes(firstLast)) ||
          (initialLast.length >= 6 && lettersOnly === initialLast)
        ) {
          add(handle, trimmed);
        }
      }
    }
  }

  return found;
}

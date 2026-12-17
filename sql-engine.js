'use strict';

(function (global) {
  const DB_FILES = {
    AdventureWorksDW2019: './advworksdw2019.db',
    adventureworks: './adventureworks.db',
    AdventureWorksDW2020: './advworksdw2020.db'
  };

  const JOIN_TOPICS = ['INNER JOIN', 'Multi-Table JOIN', 'LEFT JOIN', 'SELF JOIN'];
  const EXAM_SIZE = 15;
  const MAX_ROWS_CAP = 5000;

  const FORBIDDEN_KEYWORDS = [
    'INSERT', 'UPDATE', 'DELETE', 'DROP', 'ALTER', 'CREATE', 'ATTACH', 'DETACH',
    'PRAGMA', 'VACUUM', 'REPLACE', 'BEGIN', 'COMMIT', 'ROLLBACK', 'SAVEPOINT', 'REINDEX'
  ];

  const TSQL_HINTS = [
    [/\bSELECT\s+TOP\s+\d+/i, 'SQLite không hỗ trợ `SELECT TOP N` của T-SQL — hãy dùng `LIMIT N` ở cuối truy vấn.'],
    [/\bISNULL\s*\(/i, 'SQLite không có hàm `ISNULL(a, b)` — hãy dùng `COALESCE(a, b)` hoặc `IFNULL(a, b)`.'],
    [/\bLEN\s*\(/i, 'SQLite dùng `LENGTH(str)` thay cho `LEN(str)`.'],
    [/\bGETDATE\s*\(\s*\)/i, "SQLite dùng `DATE('now')` hoặc `CURRENT_TIMESTAMP` thay cho `GETDATE()`."],
    [/\bDATEDIFF\s*\(/i, 'SQLite không có `DATEDIFF(...)` — hãy dùng `julianday(d2) - julianday(d1)`.'],
    [/\bYEAR\s*\(/i, "SQLite dùng `strftime('%Y', date_col)` thay cho `YEAR(date_col)`."],
    [/\bMONTH\s*\(/i, "SQLite dùng `strftime('%m', date_col)` thay cho `MONTH(date_col)`."],
    [/\bDAY\s*\(/i, "SQLite dùng `strftime('%d', date_col)` thay cho `DAY(date_col)`."]
  ];

  let sqlJsPromise = null;
  let bankPromise = null;
  let mock1Promise = null;
  let schemaPromise = null;
  const dbPromises = {};

  function prewarm() {
    if (!sqlJsPromise) {
      if (typeof global.initSqlJs !== 'function') {
        return Promise.reject(new Error('Không tìm thấy thư viện sql-wasm.js'));
      }
      sqlJsPromise = global.initSqlJs({
        locateFile: function (file) {
          return './' + file;
        }
      });
    }
    return sqlJsPromise;
  }

  function loadBank() {
    if (!bankPromise) {
      bankPromise = fetch('./question_bank.json').then(function (res) {
        if (!res.ok) throw new Error('Không tải được question_bank.json (HTTP ' + res.status + ')');
        return res.json();
      }).then(function (questions) {
        const byId = {};
        questions.forEach(function (q) {
          byId[Number(q.id)] = q;
        });
        return { questions: questions, byId: byId };
      });
    }
    return bankPromise;
  }

  function loadMockTest1() {
    if (!mock1Promise) {
      mock1Promise = fetch('./mock_test_1.json').then(function (res) {
        if (!res.ok) throw new Error('Không tải được mock_test_1.json (HTTP ' + res.status + ')');
        return res.json();
      }).then(function (questions) {
        const byId = {};
        questions.forEach(function (q) {
          byId[Number(q.id)] = q;
        });
        return { questions: questions, byId: byId };
      });
    }
    return mock1Promise;
  }

  async function getMockTest1() {
    const data = await loadMockTest1();
    const formatted = (data.questions || []).map(function (q, idx) {
      return {
        number: idx + 1,
        id: q.id,
        code: q.code,
        db_name: q.db_name,
        topic: q.topic,
        difficulty: q.difficulty,
        prompt_vn: q.prompt_vn,
        prompt_en: q.prompt_en,
        tables_used: Array.isArray(q.tables_used) ? q.tables_used : [],
        join_hint: q.join_hint || '',
        key_columns: q.key_columns || '',
        expected_preview: q.expected_preview,
        expected_row_count: q.expected_row_count,
        hint_vn: q.hint_vn,
        explanation_vn: q.explanation_vn,
        solution_sql: q.solution_sql
      };
    });
    return {
      mode: 'mock1',
      title: 'Mock Test 1',
      total_questions: formatted.length,
      questions: formatted
    };
  }

  function getSchemas() {
    if (!schemaPromise) {
      schemaPromise = fetch('./schema.json').then(function (res) {
        if (!res.ok) throw new Error('Không tải được schema.json (HTTP ' + res.status + ')');
        return res.json();
      }).then(function (data) {
        return data.databases || {};
      });
    }
    return schemaPromise;
  }

  function executeSql(db, sql) {
    let stmt = null;
    try {
      stmt = db.prepare(String(sql || ''));
      const columns = stmt.getColumnNames() || [];
      const rows = [];
      while (stmt.step()) {
        rows.push(stmt.get());
        if (rows.length >= MAX_ROWS_CAP) break;
      }
      return { ok: true, columns: columns, rows: rows };
    } catch (err) {
      return { ok: false, error: err && err.message ? err.message : String(err) };
    } finally {
      if (stmt) {
        try {
          stmt.free();
        } catch (_e) {
          // ignore
        }
      }
    }
  }

  function loadSchemaMetadataFromDb(db) {
    const res = executeSql(db, "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name;");
    const tables = res.ok ? res.rows.map(function (r) { return String(r[0]); }) : [];
    const columnsByTable = {};
    const allColumnsSet = new Set();

    tables.forEach(function (tbl) {
      const safeTbl = tbl.replace(/"/g, '""');
      const info = executeSql(db, 'PRAGMA table_info("' + safeTbl + '");');
      const nameIdx = info.ok ? info.columns.indexOf('name') : -1;
      const cols = (info.ok && nameIdx >= 0) ? info.rows.map(function (r) { return String(r[nameIdx]); }) : [];
      columnsByTable[tbl] = cols;
      cols.forEach(function (c) { allColumnsSet.add(c); });
    });

    return {
      tables: tables,
      columnsByTable: columnsByTable,
      allColumns: Array.from(allColumnsSet)
    };
  }

  function getDb(dbName) {
    const fileUrl = DB_FILES[dbName];
    if (!fileUrl) {
      return Promise.reject(new Error("Không tìm thấy database '" + dbName + "'"));
    }
    if (!dbPromises[dbName]) {
      dbPromises[dbName] = Promise.all([
        prewarm(),
        fetch(fileUrl).then(function (res) {
          if (!res.ok) throw new Error('Không tải được file DB ' + fileUrl + ' (HTTP ' + res.status + ')');
          return res.arrayBuffer();
        })
      ]).then(function (pair) {
        const SQL = pair[0];
        const buf = pair[1];
        const db = new SQL.Database(new Uint8Array(buf));
        const schemaCache = loadSchemaMetadataFromDb(db);
        return { db: db, schemaCache: schemaCache };
      });
    }
    return dbPromises[dbName];
  }

  function shuffleArray(arr) {
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i -= 1) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  function uniqueStrings(arr) {
    const seen = new Set();
    const out = [];
    (arr || []).forEach(function (item) {
      if (!seen.has(item)) {
        seen.add(item);
        out.push(item);
      }
    });
    return out;
  }

  function weightedPickQuestions(pool, count, dw20Target) {
    if (pool.length <= count) return shuffleArray(pool).slice(0, count);

    const byDb = {
      AdventureWorksDW2019: shuffleArray(pool.filter(function (q) { return q.db_name === 'AdventureWorksDW2019'; })),
      adventureworks: shuffleArray(pool.filter(function (q) { return q.db_name === 'adventureworks'; })),
      AdventureWorksDW2020: shuffleArray(pool.filter(function (q) { return q.db_name === 'AdventureWorksDW2020'; }))
    };

    const picked = [];
    const usedIds = new Set();

    const dw20N = Math.min(dw20Target, byDb.AdventureWorksDW2020.length, count);
    byDb.AdventureWorksDW2020.slice(0, dw20N).forEach(function (q) {
      picked.push(q);
      usedIds.add(q.id);
    });

    const usedTopics = new Set();
    picked.forEach(function (q) { usedTopics.add(q.topic); });

    const order = shuffleArray(['AdventureWorksDW2019', 'adventureworks']);
    let idx = 0;
    while (picked.length < count) {
      const dbKey = order[idx % 2];
      idx += 1;
      let candidates = byDb[dbKey].filter(function (q) { return !usedIds.has(q.id); });
      if (candidates.length === 0) {
        candidates = pool.filter(function (q) { return !usedIds.has(q.id); });
      }
      if (candidates.length === 0) break;

      const chosen = candidates.find(function (q) { return !usedTopics.has(q.topic); }) || candidates[0];
      picked.push(chosen);
      usedIds.add(chosen.id);
      usedTopics.add(chosen.topic);
    }

    return picked;
  }

  async function sampleExam(dbFilter, topicFilter) {
    const bank = await loadBank();
    const allQuestions = bank.questions || [];
    const topicsSet = new Set();
    const dbCounts = {};
    let joinTotal = 0;

    allQuestions.forEach(function (q) {
      topicsSet.add(q.topic);
      dbCounts[q.db_name] = (dbCounts[q.db_name] || 0) + 1;
      if (JOIN_TOPICS.indexOf(q.topic) >= 0) joinTotal += 1;
    });

    const topics = Array.from(topicsSet).sort();
    const joinPercent = allQuestions.length === 0
      ? 0
      : Number((joinTotal * 100.0 / allQuestions.length).toFixed(1));

    const dbF = dbFilter && String(dbFilter).trim() && dbFilter !== 'ALL' ? String(dbFilter).trim() : null;
    const topF = topicFilter && String(topicFilter).trim() && topicFilter !== 'ALL' ? String(topicFilter).trim() : null;

    let filtered = allQuestions;
    if (dbF) {
      filtered = filtered.filter(function (q) { return q.db_name === dbF; });
    }
    if (topF === 'JOIN_ALL') {
      filtered = filtered.filter(function (q) { return JOIN_TOPICS.indexOf(q.topic) >= 0; });
    } else if (topF) {
      filtered = filtered.filter(function (q) { return q.topic === topF; });
    }

    let selected;
    if (!dbF && !topF) {
      const joinPool = allQuestions.filter(function (q) { return JOIN_TOPICS.indexOf(q.topic) >= 0; });
      const corePool = allQuestions.filter(function (q) { return JOIN_TOPICS.indexOf(q.topic) < 0; });
      const joinTarget = Math.random() < 0.5 ? 5 : 6;
      const coreTarget = EXAM_SIZE - joinTarget;
      const chosenJoins = weightedPickQuestions(joinPool, joinTarget, 1);
      const chosenCores = weightedPickQuestions(corePool, coreTarget, 1);
      selected = shuffleArray(chosenJoins.concat(chosenCores));
    } else if (!dbF) {
      selected = shuffleArray(weightedPickQuestions(filtered, EXAM_SIZE, 2));
    } else if (!topF) {
      const jPool = shuffleArray(filtered.filter(function (q) { return JOIN_TOPICS.indexOf(q.topic) >= 0; }));
      const cPool = shuffleArray(filtered.filter(function (q) { return JOIN_TOPICS.indexOf(q.topic) < 0; }));
      selected = shuffleArray(jPool.slice(0, 6).concat(cPool.slice(0, EXAM_SIZE - 6)));
    } else {
      selected = shuffleArray(filtered).slice(0, EXAM_SIZE);
    }

    const formatted = selected.map(function (q, idx) {
      return {
        number: idx + 1,
        id: q.id,
        code: q.code,
        db_name: q.db_name,
        topic: q.topic,
        difficulty: q.difficulty,
        prompt_vn: q.prompt_vn,
        prompt_en: q.prompt_en,
        tables_used: Array.isArray(q.tables_used) ? q.tables_used : [],
        join_hint: q.join_hint || '',
        expected_preview: q.expected_preview,
        expected_row_count: q.expected_row_count,
        hint_vn: q.hint_vn,
        explanation_vn: q.explanation_vn,
        solution_sql: q.solution_sql
      };
    });

    return {
      total_bank_size: allQuestions.length,
      db_counts: dbCounts,
      join_count: joinTotal,
      join_percent: joinPercent,
      databases: Object.keys(DB_FILES),
      topics: topics,
      questions: formatted
    };
  }

  function formatCell(val) {
    if (val === null || val === undefined) return 'NULL';
    if (typeof val === 'number' && !Number.isInteger(val)) {
      const s = val.toFixed(6).replace(/\.?0+$/, '');
      return s === '-0' ? '0' : s;
    }
    return String(val);
  }

  function formatAsciiTable(columns, rows, maxRows) {
    if (!columns || columns.length === 0) return '(0 rows)';

    const displayRows = maxRows && rows.length > maxRows ? rows.slice(0, maxRows) : rows;
    const truncatedCount = maxRows && rows.length > maxRows ? (rows.length - maxRows) : 0;

    const widths = columns.map(function (col) { return String(col).length; });
    const strRows = displayRows.map(function (row) {
      return columns.map(function (_col, idx) {
        const cell = formatCell(row[idx]);
        if (cell.length > widths[idx]) widths[idx] = cell.length;
        return cell;
      });
    });

    const header = columns.map(function (col, i) {
      return String(col).padEnd(widths[i], ' ');
    }).join('  ').replace(/\s+$/, '');

    const divider = widths.map(function (w) {
      return '-'.repeat(w);
    }).join('  ').replace(/\s+$/, '');

    const lines = [header, divider];
    strRows.forEach(function (r) {
      const line = r.map(function (cell, i) {
        return cell.padEnd(widths[i], ' ');
      }).join('  ').replace(/\s+$/, '');
      lines.push(line);
    });

    if (truncatedCount > 0) {
      lines.push('... (' + truncatedCount + ' more rows, total ' + rows.length + ' rows)');
    }

    return lines.join('\n');
  }

  function stripComments(sql) {
    return String(sql || '')
      .replace(/\/\*[\s\S]*?\*\//g, ' ')
      .replace(/--[^\r\n]*/g, ' ');
  }

  function stripQuotes(sql) {
    return String(sql || '')
      .replace(/'(?:''|[^'])*'/g, " '' ")
      .replace(/"(?:""|[^"])*"/g, ' "" ');
  }

  function validateReadOnlySql(rawSql) {
    const sql = String(rawSql || '').trim();
    if (!sql) {
      return {
        ok: false,
        error_type: 'empty',
        summary_vn: 'Bạn chưa nhập câu lệnh SQL nào.',
        diagnostics: ['Hãy nhập truy vấn SELECT vào ô Answer rồi nhấn Check.']
      };
    }

    const noComments = stripComments(sql).trim();
    if (!noComments) {
      return {
        ok: false,
        error_type: 'empty',
        summary_vn: 'Truy vấn chỉ chứa comment, không có câu lệnh SQL.',
        diagnostics: ['Hãy viết câu lệnh SELECT bên dưới comment.']
      };
    }

    const unquoted = stripQuotes(noComments);
    const statements = unquoted.split(';').map(function (s) { return s.trim(); }).filter(Boolean);
    if (statements.length > 1) {
      return {
        ok: false,
        error_type: 'multi_statement',
        summary_vn: 'Chỉ được phép chạy 1 câu lệnh SELECT duy nhất mỗi lần kiểm tra.',
        diagnostics: ['Hệ thống phát hiện nhiều hơn 1 câu lệnh (có nhiều dấu `;` ngăn cách). Hãy giữ lại duy nhất 1 truy vấn.']
      };
    }

    for (let i = 0; i < FORBIDDEN_KEYWORDS.length; i += 1) {
      const kw = FORBIDDEN_KEYWORDS[i];
      if (new RegExp('\\b' + kw + '\\b', 'i').test(unquoted)) {
        return {
          ok: false,
          error_type: 'forbidden',
          summary_vn: 'Lệnh `' + kw + '` không được phép trong môi trường luyện tập chỉ đọc (read-only).',
          diagnostics: ['Môi trường luyện thi chỉ cho phép các câu lệnh truy vấn đọc dữ liệu (`SELECT` hoặc `WITH ... SELECT`).']
        };
      }
    }

    if (!/^\s*(SELECT|WITH)\b/i.test(unquoted)) {
      return {
        ok: false,
        error_type: 'invalid_start',
        summary_vn: 'Câu lệnh phải bắt đầu bằng `SELECT` hoặc `WITH` (CTE).',
        diagnostics: ['Kiểm tra lại từ khóa đầu tiên của câu truy vấn.']
      };
    }

    return { ok: true };
  }

  function levenshtein(a, b) {
    const s = String(a).toLowerCase();
    const t = String(b).toLowerCase();
    const m = s.length;
    const n = t.length;
    if (m === 0) return n;
    if (n === 0) return m;

    const d = Array.from({ length: m + 1 }, function () {
      return new Array(n + 1).fill(0);
    });
    for (let i = 0; i <= m; i += 1) d[i][0] = i;
    for (let j = 0; j <= n; j += 1) d[0][j] = j;

    for (let i = 1; i <= m; i += 1) {
      for (let j = 1; j <= n; j += 1) {
        const cost = s[i - 1] === t[j - 1] ? 0 : 1;
        d[i][j] = Math.min(
          d[i - 1][j] + 1,
          d[i][j - 1] + 1,
          d[i - 1][j - 1] + cost
        );
      }
    }
    return d[m][n];
  }

  function closestMatch(target, candidates) {
    if (!candidates || candidates.length === 0) return null;
    let best = candidates[0];
    let bestDist = levenshtein(target, best);
    for (let i = 1; i < candidates.length; i += 1) {
      const dist = levenshtein(target, candidates[i]);
      if (dist < bestDist) {
        best = candidates[i];
        bestDist = dist;
      }
    }
    const maxDist = Math.max(Math.floor(String(target).length / 2) + 2, 5);
    return bestDist <= maxDist ? best : null;
  }

  function collectTsqlHints(userSql) {
    const hints = [];
    TSQL_HINTS.forEach(function (pair) {
      if (pair[0].test(userSql)) hints.push(pair[1]);
    });
    return hints;
  }

  function collectStaticPitfalls(userSql) {
    const hints = [];
    if (/=\s*NULL\b/i.test(userSql) || /(!=|<>)\s*NULL\b/i.test(userSql)) {
      hints.push('Phát hiện phép so sánh `= NULL` hoặc `!= NULL` — trong SQL phải dùng `IS NULL` hoặc `IS NOT NULL`.');
    }
    if (/,\s*FROM\b/i.test(userSql)) {
      hints.push('Có dấu phẩy thừa ngay trước từ khóa `FROM`.');
    }
    return uniqueStrings(hints.concat(collectTsqlHints(userSql)));
  }

  function diagnoseSqliteError(rawErr, userSql, tablesUsed, schemaCache) {
    const diagnostics = [];
    const errStr = String(rawErr || '');
    const tables = schemaCache.tables || [];
    const colsByTbl = schemaCache.columnsByTable || {};
    const allCols = schemaCache.allColumns || [];

    let m;
    if ((m = errStr.match(/no such table:\s*([^\s]+)/i))) {
      const badTbl = m[1].replace(/["'\[\]]/g, '');
      if (badTbl.indexOf('.') >= 0) {
        const underscoreVer = badTbl.replace(/\./g, '_');
        const bareVer = badTbl.split('.').pop();
        const matchedUnderscore = tables.find(function (t) { return t.toLowerCase() === underscoreVer.toLowerCase(); });
        const matchedBare = tables.find(function (t) { return t.toLowerCase() === bareVer.toLowerCase(); });

        if (matchedUnderscore) {
          diagnostics.push('Bảng `' + badTbl + '` không tồn tại — trong SQLite schema dùng dấu gạch dưới `_`, hãy đổi thành `' + matchedUnderscore + '`.');
        } else if (matchedBare) {
          diagnostics.push('Bảng `' + badTbl + '` không tồn tại — trong SQLite schema không dùng prefix `dbo.`/`schema.`, hãy đổi thành `' + matchedBare + '`.');
        } else {
          diagnostics.push('Bảng `' + badTbl + '` không tồn tại. Gợi ý các bảng hợp lệ: ' + tables.join(', ') + '.');
        }
      } else {
        const suggestion = closestMatch(badTbl, tables);
        let msg = 'Không tìm thấy bảng `' + badTbl + '`.';
        if (suggestion) msg += ' Có phải bạn muốn viết `' + suggestion + '`?';
        diagnostics.push(msg);
      }
    } else if ((m = errStr.match(/no such column:\s*([^\s]+)/i))) {
      const badCol = m[1].replace(/["'\[\]]/g, '');
      const colNameOnly = badCol.split('.').pop();
      let candidateCols = [];
      (Array.isArray(tablesUsed) ? tablesUsed : []).forEach(function (t) {
        candidateCols = candidateCols.concat(colsByTbl[t] || []);
      });
      if (candidateCols.length === 0) candidateCols = allCols;

      const suggestion = closestMatch(colNameOnly, uniqueStrings(candidateCols));
      let msg = 'Không tìm thấy cột `' + badCol + '`.';
      if (suggestion) msg += ' Có phải bạn muốn viết `' + suggestion + '`?';
      diagnostics.push(msg);

      if (userSql.indexOf('"' + badCol + '"') >= 0) {
        diagnostics.push('Lưu ý: Bạn đang dùng dấu nháy kép `"' + badCol + '"`. SQLite hiểu nháy kép là tên cột; nếu muốn so sánh chuỗi văn bản hãy dùng dấu nháy đơn `\'' + badCol + '\'`.');
      }
      if (badCol.indexOf('.') >= 0) {
        const prefix = badCol.split('.')[0];
        diagnostics.push('Kiểm tra lại alias bảng `' + prefix + '` đã được khai báo trong mệnh đề `FROM` / `JOIN` chưa.');
      }
    } else if ((m = errStr.match(/ambiguous column name:\s*([^\s]+)/i))) {
      const col = m[1];
      diagnostics.push('Tên cột `' + col + '` bị nhập nhằng vì xuất hiện ở nhiều bảng đang JOIN. Hãy ghi rõ `alias.' + col + '` (ví dụ `p.' + col + '`).');
    } else if (/misuse of aggregate/i.test(errStr)) {
      diagnostics.push('Không thể dùng hàm tổng hợp (`COUNT`, `SUM`, `AVG`, `MIN`, `MAX`) trong mệnh đề `WHERE` — hãy chuyển điều kiện đó sang mệnh đề `HAVING` (sau `GROUP BY`).');
    } else if (/SELECTs to the left and right of UNION do not have the same number of result columns/i.test(errStr)) {
      diagnostics.push('Số lượng cột ở các truy vấn hai bên `UNION` / `UNION ALL` không bằng nhau. Hãy kiểm tra lại danh sách cột trong từng `SELECT`.');
    } else if (/ORDER BY term out of range/i.test(errStr)) {
      diagnostics.push('Vị trí cột trong `ORDER BY` vượt quá số cột trả về ở `SELECT`.');
    } else if ((m = errStr.match(/near\s+"([^"]+)":\s*syntax error/i))) {
      const token = m[1];
      diagnostics.push('Lỗi cú pháp gần từ khóa/ký tự `' + token + '`.');
      diagnostics.push('Kiểm tra lại thứ tự chuẩn của SQL: `SELECT -> FROM -> WHERE -> GROUP BY -> HAVING -> ORDER BY -> LIMIT`, dấu phẩy giữa các cột và dấu ngoặc đơn đóng/mở.');
    } else {
      diagnostics.push('Lỗi SQLite: ' + errStr);
    }

    return uniqueStrings(diagnostics.concat(collectStaticPitfalls(userSql)));
  }

  function normalizeValue(val) {
    if (val === null || val === undefined) return ['null', null];
    if (typeof val === 'number') return ['num', val];
    const str = String(val).trim();
    if (/^-?\d+(\.\d+)?$/.test(str)) {
      return ['num', Number(str)];
    }
    return ['str', str];
  }

  function valuesEqual(a, b) {
    const na = normalizeValue(a);
    const nb = normalizeValue(b);
    if (na[0] === 'null' && nb[0] === 'null') return true;
    if (na[0] === 'null' || nb[0] === 'null') return false;
    if (na[0] === 'num' && nb[0] === 'num') {
      return Math.abs(na[1] - nb[1]) < 1e-4;
    }
    return String(na[1]) === String(nb[1]);
  }

  function rowSignatureString(row, colCount) {
    const parts = [];
    for (let i = 0; i < colCount; i += 1) {
      const norm = normalizeValue(row[i]);
      if (norm[0] === 'num') {
        parts.push('N:' + norm[1].toFixed(4));
      } else if (norm[0] === 'null') {
        parts.push('__NULL__');
      } else {
        parts.push('S:' + norm[1]);
      }
    }
    return JSON.stringify(parts);
  }

  function rowsEqual(rowA, rowB, colCount) {
    for (let i = 0; i < colCount; i += 1) {
      if (!valuesEqual(rowA[i], rowB[i])) return false;
    }
    return true;
  }

  async function runReadonly(dbName, userSql) {
    const safety = validateReadOnlySql(userSql);
    if (!safety.ok) return safety;

    const dbHandle = await getDb(dbName);
    const res = executeSql(dbHandle.db, userSql);
    if (!res.ok) {
      return {
        ok: false,
        error_type: 'syntax_error',
        summary_vn: 'Câu lệnh SQL bị lỗi cú pháp hoặc lỗi thực thi.',
        diagnostics: diagnoseSqliteError(res.error, userSql, [], dbHandle.schemaCache),
        raw_error: res.error
      };
    }

    return {
      ok: true,
      columns: res.columns,
      rows: res.rows,
      ascii: formatAsciiTable(res.columns, res.rows, 25)
    };
  }

  async function grade(questionId, userSql) {
    const qidNum = Number(questionId);
    let question = null;
    if (qidNum >= 100000) {
      const mock1 = await loadMockTest1();
      question = mock1.byId[qidNum];
    } else {
      const bank = await loadBank();
      question = bank.byId[qidNum];
      if (!question) {
        const mock1 = await loadMockTest1();
        question = mock1.byId[qidNum];
      }
    }
    if (!question) {
      throw new Error('Không tìm thấy câu hỏi ID ' + questionId);
    }

    const dbHandle = await getDb(question.db_name);
    const safety = validateReadOnlySql(userSql);
    const expRes = executeSql(dbHandle.db, question.solution_sql);
    const expCols = expRes.columns || [];
    const expRows = expRes.rows || [];
    const expAscii = expRes.ok ? formatAsciiTable(expCols, expRows, 20) : '';

    if (!safety.ok) {
      return {
        passed: false,
        error_type: safety.error_type,
        summary_vn: safety.summary_vn,
        diagnostics: safety.diagnostics,
        expected_ascii: expAscii,
        got_ascii: '(Không thể chạy truy vấn)',
        expected_columns: expCols,
        got_columns: [],
        expected_row_count: expRows.length,
        got_row_count: 0,
        row_diffs: []
      };
    }

    const userRes = executeSql(dbHandle.db, userSql);
    if (!userRes.ok) {
      return {
        passed: false,
        error_type: 'syntax_error',
        summary_vn: 'Câu lệnh SQL bị lỗi cú pháp hoặc tên bảng/cột không hợp lệ.',
        diagnostics: diagnoseSqliteError(userRes.error, userSql, question.tables_used || [], dbHandle.schemaCache),
        raw_error: userRes.error,
        expected_ascii: expAscii,
        got_ascii: 'ERROR: ' + userRes.error,
        expected_columns: expCols,
        got_columns: [],
        expected_row_count: expRows.length,
        got_row_count: 0,
        row_diffs: []
      };
    }

    const gotCols = userRes.columns || [];
    const gotRows = userRes.rows || [];
    const gotAscii = gotRows.length === 0 ? '(0 rows returned)' : formatAsciiTable(gotCols, gotRows, 20);
    const diagnostics = [];

    // Case 1: 0 rows returned
    if (gotRows.length === 0) {
      diagnostics.push('Truy vấn chạy hợp lệ nhưng trả về 0 dòng (mong đợi ' + expRows.length + ' dòng).');
      diagnostics.push("Kiểm tra lại điều kiện lọc `WHERE` / `HAVING`: chú ý chữ hoa-thường trong chuỗi (ví dụ `'Red'` khác `'red'`), dấu ngày `YYYY-MM-DD`, hoặc điều kiện `AND` quá chặt.");
      return {
        passed: false,
        error_type: 'empty_result',
        summary_vn: 'Kết quả trống (0 dòng) — điều kiện lọc chưa khớp dữ liệu.',
        diagnostics: uniqueStrings(diagnostics.concat(collectStaticPitfalls(userSql))),
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: 0,
        row_diffs: []
      };
    }

    // Case 2: Column count mismatch
    if (gotCols.length !== expCols.length) {
      diagnostics.push('Sai số lượng cột: mong đợi ' + expCols.length + ' cột (`' + expCols.join(', ') + '`), nhưng truy vấn trả về ' + gotCols.length + ' cột (`' + gotCols.join(', ') + '`).');
      const expLower = expCols.map(function (c) { return c.toLowerCase(); });
      const gotLower = gotCols.map(function (c) { return c.toLowerCase(); });
      const missingCols = expCols.filter(function (ec) { return gotLower.indexOf(ec.toLowerCase()) < 0; });
      const extraCols = gotCols.filter(function (gc) { return expLower.indexOf(gc.toLowerCase()) < 0; });
      if (missingCols.length > 0) diagnostics.push('Cột còn thiếu: `' + missingCols.join(', ') + '`.');
      if (extraCols.length > 0) diagnostics.push('Cột bị dư hoặc sai alias: `' + extraCols.join(', ') + '`.');

      return {
        passed: false,
        error_type: 'column_mismatch',
        summary_vn: 'Sai số lượng cột (mong đợi ' + expCols.length + ', nhận được ' + gotCols.length + ').',
        diagnostics: uniqueStrings(diagnostics.concat(collectStaticPitfalls(userSql))),
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: gotRows.length,
        row_diffs: []
      };
    }

    // Case 3: Column name or order mismatch (case-insensitive)
    const colMismatches = [];
    expCols.forEach(function (ec, idx) {
      const gc = gotCols[idx];
      if (ec.toLowerCase() !== gc.toLowerCase()) {
        colMismatches.push('Cột ' + (idx + 1) + ': mong đợi `' + ec + '`, nhận được `' + gc + '` (kiểm tra thứ tự cột hoặc đặt `AS ' + ec + '`)');
      }
    });
    if (colMismatches.length > 0) {
      return {
        passed: false,
        error_type: 'column_name_mismatch',
        summary_vn: 'Tên cột hoặc thứ tự cột trong SELECT chưa khớp yêu cầu.',
        diagnostics: uniqueStrings(colMismatches.concat(collectStaticPitfalls(userSql))),
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: gotRows.length,
        row_diffs: []
      };
    }

    // Case 4: Row count mismatch
    if (gotRows.length !== expRows.length) {
      diagnostics.push('Sai số dòng: mong đợi ' + expRows.length + ' dòng, nhận được ' + gotRows.length + ' dòng.');
      const sol = String(question.solution_sql || '');

      if (gotRows.length > expRows.length) {
        if (/\bLIMIT\s+\d+/i.test(sol) && !/\bLIMIT\s+\d+/i.test(userSql)) {
          diagnostics.push('Truy vấn đang thiếu mệnh đề `LIMIT` ở cuối để giới hạn số dòng.');
        }
        if (/\bUNION\b(?!\s+ALL)/i.test(sol) && /\bUNION\s+ALL\b/i.test(userSql)) {
          diagnostics.push('Bạn đang dùng `UNION ALL` (giữ cả dòng trùng lặp) trong khi đề bài yêu cầu `UNION` (loại bỏ trùng lặp).');
        }
        if (/\bSELECT\s+DISTINCT\b/i.test(sol) && !/\bDISTINCT\b/i.test(userSql)) {
          diagnostics.push('Kết quả bị trùng dòng — bạn cần thêm `DISTINCT` hoặc kiểm tra điều kiện `JOIN`.');
        }
        if (/\bHAVING\b/i.test(sol) && !/\bHAVING\b/i.test(userSql)) {
          diagnostics.push('Bạn chưa lọc nhóm bằng mệnh đề `HAVING`.');
        }
      } else {
        if (/\bLEFT\s+(OUTER\s+)?JOIN\b/i.test(sol) && !/\bLEFT\s+(OUTER\s+)?JOIN\b/i.test(userSql)) {
          diagnostics.push('Bạn đang dùng `INNER JOIN` (hoặc `JOIN`) làm rơi mất các bản ghi không khớp — thử dùng `LEFT JOIN`.');
        }
        if (/\bUNION\s+ALL\b/i.test(sol) && /\bUNION\b(?!\s+ALL)/i.test(userSql)) {
          diagnostics.push('Bạn đang dùng `UNION` (loại bỏ dòng trùng) trong khi đề bài yêu cầu `UNION ALL` (giữ lại tất cả các dòng).');
        }
      }

      return {
        passed: false,
        error_type: 'row_count_mismatch',
        summary_vn: 'Số lượng dòng không khớp (mong đợi ' + expRows.length + ', nhận được ' + gotRows.length + ').',
        diagnostics: uniqueStrings(diagnostics.concat(collectStaticPitfalls(userSql))),
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: gotRows.length,
        row_diffs: []
      };
    }

    // Case 5: Same shape — compare row-by-row
    const rowDiffs = [];
    const cellMessages = [];
    for (let idx = 0; idx < expRows.length; idx += 1) {
      const erow = expRows[idx];
      const grow = gotRows[idx];
      if (rowsEqual(erow, grow, expCols.length)) continue;

      rowDiffs.push(idx);
      for (let cidx = 0; cidx < expCols.length; cidx += 1) {
        if (!valuesEqual(erow[cidx], grow[cidx])) {
          if (cellMessages.length < 5) {
            cellMessages.push(
              'Dòng ' + (idx + 1) + ', cột `' + expCols[cidx] + '`: mong đợi `' +
              formatCell(erow[cidx]) + '`, nhận được `' + formatCell(grow[cidx]) + '`.'
            );
          }
        }
      }
    }

    if (rowDiffs.length === 0) {
      return {
        passed: true,
        error_type: null,
        summary_vn: 'Chính xác! Kết quả truy vấn khớp hoàn toàn với đáp án chuẩn.',
        diagnostics: [],
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: gotRows.length,
        row_diffs: []
      };
    }

    // Check unordered multiset equality -> pure ORDER BY issue
    const expSigs = expRows.map(function (r) { return rowSignatureString(r, expCols.length); }).sort();
    const gotSigs = gotRows.map(function (r) { return rowSignatureString(r, gotCols.length); }).sort();
    let multisetEqual = expSigs.length === gotSigs.length;
    if (multisetEqual) {
      for (let i = 0; i < expSigs.length; i += 1) {
        if (expSigs[i] !== gotSigs[i]) {
          multisetEqual = false;
          break;
        }
      }
    }

    if (multisetEqual) {
      if (Number(question.order_sensitive) === 0) {
        return {
          passed: true,
          error_type: null,
          summary_vn: 'Chính xác! Dữ liệu kết quả khớp hoàn toàn.',
          diagnostics: [],
          expected_ascii: expAscii,
          got_ascii: gotAscii,
          expected_columns: expCols,
          got_columns: gotCols,
          expected_row_count: expRows.length,
          got_row_count: gotRows.length,
          row_diffs: []
        };
      }
      diagnostics.push('Dữ liệu các dòng đều đúng nhưng SAI THỨ TỰ SẮP XẾP — hãy kiểm tra lại mệnh đề `ORDER BY` (`ASC` / `DESC` hoặc thứ tự cột sắp xếp).');
      if (cellMessages.length > 0) diagnostics.push(cellMessages[0]);
      return {
        passed: false,
        error_type: 'order_mismatch',
        summary_vn: 'Dữ liệu đúng nhưng sai thứ tự sắp xếp (ORDER BY).',
        diagnostics: uniqueStrings(diagnostics),
        expected_ascii: expAscii,
        got_ascii: gotAscii,
        expected_columns: expCols,
        got_columns: gotCols,
        expected_row_count: expRows.length,
        got_row_count: gotRows.length,
        row_diffs: rowDiffs
      };
    }

    diagnostics.push('Có ' + rowDiffs.length + '/' + expRows.length + ' dòng có giá trị chưa khớp với đáp án:');
    return {
      passed: false,
      error_type: 'value_mismatch',
      summary_vn: 'Giá trị dữ liệu chưa khớp ở ' + rowDiffs.length + ' dòng.',
      diagnostics: uniqueStrings(diagnostics.concat(cellMessages, collectStaticPitfalls(userSql))),
      expected_ascii: expAscii,
      got_ascii: gotAscii,
      expected_columns: expCols,
      got_columns: gotCols,
      expected_row_count: expRows.length,
      got_row_count: gotRows.length,
      row_diffs: rowDiffs
    };
  }

  global.SqlExamEngine = {
    prewarm: prewarm,
    sampleExam: sampleExam,
    getMockTest1: getMockTest1,
    getSchemas: getSchemas,
    runReadonly: runReadonly,
    grade: grade
  };
})(window);

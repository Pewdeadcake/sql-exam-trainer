'use strict';

(function () {
  const EXAM_DURATION_SEC = 45 * 60; // 45 minutes
  const PENALTY_PCTS = [0, 33.3, 66.7, 100];

  const SQL_KEYWORDS = new Set([
    'SELECT', 'FROM', 'WHERE', 'AND', 'OR', 'NOT', 'IN', 'BETWEEN', 'LIKE',
    'IS', 'NULL', 'AS', 'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER',
    'ON', 'GROUP', 'BY', 'HAVING', 'ORDER', 'ASC', 'DESC', 'LIMIT', 'OFFSET',
    'UNION', 'ALL', 'DISTINCT', 'WITH', 'CASE', 'WHEN', 'THEN', 'ELSE', 'END',
    'CAST', 'EXISTS', 'CROSS', 'INTEGER', 'TEXT', 'REAL'
  ]);

  const SQL_FUNCTIONS = new Set([
    'COUNT', 'SUM', 'AVG', 'MIN', 'MAX', 'ROUND', 'COALESCE', 'IFNULL',
    'NULLIF', 'UPPER', 'LOWER', 'SUBSTR', 'LENGTH', 'INSTR', 'STRFTIME',
    'JULIANDAY', 'DATE', 'TRIM', 'LTRIM', 'RTRIM', 'REPLACE'
  ]);

  const state = {
    questions: [],
    results: {}, // qid -> { passed, attempts, wrongChecks, mark }
    submitted: false,
    schemasByDb: null,
    activeSchemaDb: 'AdventureWorksDW2019',
    activeSchemaTable: null,
    remainingSeconds: EXAM_DURATION_SEC,
    timerInterval: null,
    examRequestSeq: 0
  };

  const els = {
    bankInfo: document.getElementById('bank-info'),
    scoreDisplay: document.getElementById('score-display'),
    timerPill: document.getElementById('timer-pill'),
    timerDisplay: document.getElementById('timer-display'),
    dbSelect: document.getElementById('db-select'),
    topicSelect: document.getElementById('topic-select'),
    btnNewExam: document.getElementById('btn-new-exam'),
    btnSchema: document.getElementById('btn-schema'),
    btnNavSubmit: document.getElementById('btn-nav-submit'),
    navPills: document.getElementById('nav-pills'),
    loadingBanner: document.getElementById('loading-banner'),
    questionsContainer: document.getElementById('questions-container'),
    submitBar: document.getElementById('submit-bar'),
    checkedProgress: document.getElementById('checked-progress'),
    btnSubmitExam: document.getElementById('btn-submit-exam'),
    summaryCard: document.getElementById('summary-card'),
    summaryTitle: document.getElementById('summary-title'),
    summarySubtitle: document.getElementById('summary-subtitle'),
    summaryBody: document.getElementById('summary-body'),
    btnSummaryNew: document.getElementById('btn-summary-new'),
    confirmModal: document.getElementById('confirm-modal'),
    confirmModalText: document.getElementById('confirm-modal-text'),
    btnCancelSubmit: document.getElementById('btn-cancel-submit'),
    btnConfirmSubmit: document.getElementById('btn-confirm-submit'),
    schemaBackdrop: document.getElementById('schema-backdrop'),
    schemaDrawer: document.getElementById('schema-drawer'),
    btnCloseSchema: document.getElementById('btn-close-schema'),
    schemaDbTabs: document.getElementById('schema-db-tabs'),
    schemaTabs: document.getElementById('schema-tabs'),
    schemaContent: document.getElementById('schema-content')
  };

  function calcPenaltyPct(wrongChecks) {
    const idx = Math.min(Math.max(0, wrongChecks), 3);
    return PENALTY_PCTS[idx];
  }

  function calcEarnedMark(wrongChecks) {
    const raw = Math.max(0, 1 - wrongChecks / 3);
    return Number(raw.toFixed(2));
  }

  function formatDurationMMSS(sec) {
    const s = Math.max(0, sec);
    const m = String(Math.floor(s / 60)).padStart(2, '0');
    const r = String(s % 60).padStart(2, '0');
    return m + ':' + r;
  }

  function formatDurationVietnamese(sec) {
    const s = Math.max(0, sec);
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return mins + ' phút ' + String(secs).padStart(2, '0') + ' giây';
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function formatInlineCode(str) {
    return escapeHtml(str).replace(/`([^`]+)`/g, '<code>$1</code>');
  }

  function highlightSql(code) {
    const tokenRe = /(--[^\n]*|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|\b\d+(?:\.\d+)?\b|\b[A-Za-z_][A-Za-z0-9_]*\b)/g;
    let out = '';
    let lastIdx = 0;
    let match;

    while ((match = tokenRe.exec(code)) !== null) {
      if (match.index > lastIdx) {
        out += escapeHtml(code.slice(lastIdx, match.index));
      }
      const tok = match[0];
      if (tok.startsWith('--') || tok.startsWith('/*')) {
        out += '<span class="tok-cmt">' + escapeHtml(tok) + '</span>';
      } else if (tok.startsWith("'")) {
        out += '<span class="tok-str">' + escapeHtml(tok) + '</span>';
      } else if (/^\d/.test(tok)) {
        out += '<span class="tok-num">' + escapeHtml(tok) + '</span>';
      } else {
        const up = tok.toUpperCase();
        if (SQL_KEYWORDS.has(up)) {
          out += '<span class="tok-kw">' + escapeHtml(tok) + '</span>';
        } else if (SQL_FUNCTIONS.has(up)) {
          out += '<span class="tok-fn">' + escapeHtml(tok) + '</span>';
        } else {
          out += escapeHtml(tok);
        }
      }
      lastIdx = tokenRe.lastIndex;
    }

    if (lastIdx < code.length) {
      out += escapeHtml(code.slice(lastIdx));
    }

    if (code.endsWith('\n') || code === '') {
      out += '\n';
    }
    return out;
  }

  function renderTimer() {
    els.timerDisplay.textContent = formatDurationMMSS(state.remainingSeconds);
    els.timerPill.classList.remove('timer-warn', 'timer-danger');
    if (state.remainingSeconds <= 300) {
      els.timerPill.classList.add('timer-danger');
    } else if (state.remainingSeconds <= 600) {
      els.timerPill.classList.add('timer-warn');
    }
  }

  function stopTimer() {
    if (state.timerInterval) {
      clearInterval(state.timerInterval);
      state.timerInterval = null;
    }
  }

  function startTimer() {
    stopTimer();
    state.remainingSeconds = EXAM_DURATION_SEC;
    renderTimer();
    state.timerInterval = setInterval(function () {
      if (state.submitted) {
        stopTimer();
        return;
      }
      state.remainingSeconds -= 1;
      if (state.remainingSeconds <= 0) {
        state.remainingSeconds = 0;
        renderTimer();
        stopTimer();
        finalizeExam(true);
        return;
      }
      renderTimer();
    }, 1000);
  }

  function updateScoreAndNav() {
    let totalMark = 0;
    let checkedCount = 0;
    const maxScale = state.questions.length;

    state.questions.forEach(function (q) {
      const r = state.results[q.id];
      if (r) {
        if (r.attempts > 0) checkedCount += 1;
        totalMark += r.mark || 0;
      }
    });

    totalMark = Number(totalMark.toFixed(2));
    els.scoreDisplay.textContent = totalMark.toFixed(2) + ' / ' + maxScale.toFixed(2);
    els.checkedProgress.textContent = 'Đã check: ' + checkedCount + ' / ' + maxScale + ' câu';

    const pills = els.navPills.querySelectorAll('.nav-pill');
    pills.forEach(function (pill, idx) {
      const q = state.questions[idx];
      if (!q) return;
      const r = state.results[q.id];
      pill.classList.remove('passed', 'failed');
      if (r && r.attempts > 0) {
        pill.classList.add(r.passed ? 'passed' : 'failed');
      }
    });
  }

  function finalizeExam(isTimeout) {
    if (state.submitted) return;
    state.submitted = true;
    stopTimer();
    els.confirmModal.classList.add('hidden');

    const totalSpentSec = EXAM_DURATION_SEC - state.remainingSeconds;
    const totalQuestions = state.questions.length;
    let totalMark = 0;
    let passedCount = 0;
    let totalWrongChecks = 0;
    const topicStats = {};

    const perQuestionRowsHtml = state.questions.map(function (q) {
      const r = state.results[q.id] || { passed: false, attempts: 0, wrongChecks: 0, mark: 0 };
      const mark = Number((r.mark || 0).toFixed(2));
      const penPct = calcPenaltyPct(r.wrongChecks || 0);
      totalMark += mark;
      if (r.passed) passedCount += 1;
      totalWrongChecks += (r.wrongChecks || 0);

      if (!topicStats[q.topic]) topicStats[q.topic] = { total: 0, passed: 0, mark: 0 };
      topicStats[q.topic].total += 1;
      topicStats[q.topic].mark += mark;
      if (r.passed) topicStats[q.topic].passed += 1;

      const statusText = r.attempts === 0
        ? '<span class="q-status">Chưa làm</span>'
        : (r.passed
          ? '<span class="q-status passed">Đúng</span>'
          : '<span class="q-status failed">Sai</span>');
      const penClass = penPct === 0 ? 'zero' : (penPct >= 100 ? 'maxed' : '');

      return '<tr>' +
        '<td><strong>Câu ' + q.number + '</strong></td>' +
        '<td><code>' + escapeHtml(q.code) + '</code></td>' +
        '<td>' + escapeHtml(q.db_name) + '</td>' +
        '<td>' + escapeHtml(q.topic) + '</td>' +
        '<td>' + r.attempts + ' (' + r.wrongChecks + ' sai)</td>' +
        '<td><span class="penalty-pill ' + penClass + '">' + penPct + '%</span></td>' +
        '<td><strong>' + mark.toFixed(2) + ' / 1.00</strong></td>' +
        '<td>' + statusText + '</td>' +
        '</tr>';
    }).join('');

    totalMark = Number(totalMark.toFixed(2));
    const scale10 = totalQuestions > 0 ? Number(((totalMark / totalQuestions) * 10).toFixed(2)) : 0;

    const topicRowsHtml = Object.keys(topicStats).map(function (t) {
      const info = topicStats[t];
      return '<tr><td>' + escapeHtml(t) + '</td><td>' + info.passed + ' / ' + info.total +
        '</td><td>' + info.mark.toFixed(2) + ' / ' + info.total.toFixed(2) + '</td></tr>';
    }).join('');

    document.querySelectorAll('.sql-textarea').forEach(function (ta) {
      ta.readOnly = true;
    });
    document.querySelectorAll('.btn-check, .btn-run, .btn-clear').forEach(function (btn) {
      btn.disabled = true;
    });
    els.btnSubmitExam.disabled = true;
    els.btnNavSubmit.disabled = true;
    els.submitBar.classList.add('hidden');

    els.summaryTitle.textContent = isTimeout
      ? 'Hết thời gian 45 phút — Bài thi đã được tự động nộp!'
      : 'Kết quả bài thi SQL (Đã nộp bài)';
    els.summarySubtitle.textContent =
      'Hoàn thành ' + passedCount + '/' + totalQuestions + ' câu đúng • Thang điểm ' + totalQuestions +
      ' (quy đổi thang 10: ' + scale10.toFixed(2) + '/10)';

    els.summaryBody.innerHTML =
      '<div class="summary-kpis">' +
      '  <div class="kpi-box highlight">' +
      '    <div class="kpi-label">Tổng điểm (Thang ' + totalQuestions + ')</div>' +
      '    <div class="kpi-value">' + totalMark.toFixed(2) + ' / ' + totalQuestions.toFixed(2) + '</div>' +
      '  </div>' +
      '  <div class="kpi-box">' +
      '    <div class="kpi-label">Tổng thời gian làm bài</div>' +
      '    <div class="kpi-value">' + escapeHtml(formatDurationVietnamese(totalSpentSec)) + '</div>' +
      '  </div>' +
      '  <div class="kpi-box">' +
      '    <div class="kpi-label">Số câu đúng</div>' +
      '    <div class="kpi-value">' + passedCount + ' / ' + totalQuestions + '</div>' +
      '  </div>' +
      '  <div class="kpi-box">' +
      '    <div class="kpi-label">Tổng số lần Check sai (Penalty)</div>' +
      '    <div class="kpi-value">' + totalWrongChecks + ' lần</div>' +
      '  </div>' +
      '</div>' +
      '<div class="summary-tables-grid">' +
      '  <div style="overflow-x:auto;">' +
      '    <h3 style="margin:0 0 8px;font-size:15px;">Chi tiết điểm từng câu</h3>' +
      '    <table class="schema-data-table">' +
      '      <thead><tr><th>Câu</th><th>Mã</th><th>Database</th><th>Chủ đề</th><th>Check</th><th>Penalty</th><th>Điểm</th><th>Trạng thái</th></tr></thead>' +
      '      <tbody>' + perQuestionRowsHtml + '</tbody>' +
      '    </table>' +
      '  </div>' +
      '  <div style="overflow-x:auto;">' +
      '    <h3 style="margin:0 0 8px;font-size:15px;">Theo chủ đề</h3>' +
      '    <table class="schema-data-table">' +
      '      <thead><tr><th>Chủ đề</th><th>Đúng</th><th>Điểm</th></tr></thead>' +
      '      <tbody>' + topicRowsHtml + '</tbody>' +
      '    </table>' +
      '  </div>' +
      '</div>';

    els.summaryCard.classList.remove('hidden');
    els.summaryCard.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function requestSubmitExam() {
    if (state.submitted || state.questions.length === 0) return;
    let checkedCount = 0;
    state.questions.forEach(function (q) {
      const r = state.results[q.id];
      if (r && r.attempts > 0) checkedCount += 1;
    });

    if (checkedCount === state.questions.length) {
      finalizeExam(false);
      return;
    }

    const unchecked = state.questions.length - checkedCount;
    els.confirmModalText.textContent =
      'Bạn mới Check ' + checkedCount + ' / ' + state.questions.length +
      ' câu (còn ' + unchecked + ' câu chưa Check sẽ tính 0.00 điểm). Bạn có muốn nộp bài và xem tổng điểm ngay không?';
    els.confirmModal.classList.remove('hidden');
  }

  function syncEditor(textarea, highlightEl, gutterEl) {
    const val = textarea.value;
    highlightEl.innerHTML = highlightSql(val);

    const lineCount = Math.max(7, val.split('\n').length);
    let gutterHtml = '';
    for (let i = 1; i <= lineCount; i += 1) {
      gutterHtml += '<div>' + i + '</div>';
    }
    gutterEl.innerHTML = gutterHtml;

    const targetHeight = Math.max(162, highlightEl.scrollHeight, lineCount * 21 + 20);
    textarea.style.height = targetHeight + 'px';
  }

  function renderResultPanel(panelEl, data, isPreviewOnly, earnedMark) {
    panelEl.classList.remove('hidden');

    if (isPreviewOnly) {
      if (!data.ok) {
        const diags = (data.diagnostics || []).map(function (d) {
          return '<li>' + formatInlineCode(d) + '</li>';
        }).join('');
        panelEl.innerHTML =
          '<div class="result-banner failed"><span>✗ Chạy thử thất bại: ' + escapeHtml(data.summary_vn) + '</span></div>' +
          '<ul class="diagnostics-list">' + diags + '</ul>';
      } else {
        panelEl.innerHTML =
          '<div class="result-banner preview"><span>▶ Kết quả chạy thử (' + data.rows.length + ' dòng) — không bị trừ penalty</span></div>' +
          '<div class="compare-scroll"><pre class="ascii-pre">' + escapeHtml(data.ascii) + '</pre></div>';
      }
      return;
    }

    if (data.passed) {
      const markText = Number(earnedMark).toFixed(2) + ' / 1.00';
      panelEl.innerHTML =
        '<div class="result-banner passed"><span>✓ Correct — ' + escapeHtml(data.summary_vn) + '</span><span>' + markText + '</span></div>' +
        '<div style="padding:12px 14px;overflow-x:auto;">' +
        '<table class="example-table">' +
        '<thead><tr><th>Test</th><th>Expected</th><th>Got</th></tr></thead>' +
        '<tbody><tr>' +
        '<td class="test-col">-- Test 1</td>' +
        '<td><pre class="ascii-pre">' + escapeHtml(data.expected_ascii) + '</pre></td>' +
        '<td style="background:#f0fdf4;"><pre class="ascii-pre">' + escapeHtml(data.got_ascii) + '</pre></td>' +
        '</tr></tbody></table></div>';
      return;
    }

    const diagHtml = (data.diagnostics || []).map(function (d) {
      return '<li>' + formatInlineCode(d) + '</li>';
    }).join('');

    const diffSet = new Set(data.row_diffs || []);

    function formatDiffAscii(asciiText) {
      const lines = String(asciiText || '').split('\n');
      return lines.map(function (line, lineIdx) {
        const dataRowIdx = lineIdx - 2;
        const isDiff = dataRowIdx >= 0 && diffSet.has(dataRowIdx);
        return '<span class="diff-line' + (isDiff ? ' is-diff' : '') + '">' + escapeHtml(line) + '</span>';
      }).join('');
    }

    panelEl.innerHTML =
      '<div class="result-banner failed"><span>✗ Incorrect — ' + escapeHtml(data.summary_vn) + '</span><span>0.00 / 1.00</span></div>' +
      '<ul class="diagnostics-list">' + diagHtml + '</ul>' +
      '<div class="compare-grid">' +
      '  <div class="compare-box">' +
      '    <div class="compare-title">Expected (' + data.expected_row_count + ' dòng)</div>' +
      '    <div class="compare-scroll"><pre class="ascii-pre">' + formatDiffAscii(data.expected_ascii) + '</pre></div>' +
      '  </div>' +
      '  <div class="compare-box">' +
      '    <div class="compare-title">Got (' + data.got_row_count + ' dòng)</div>' +
      '    <div class="compare-scroll"><pre class="ascii-pre">' + formatDiffAscii(data.got_ascii) + '</pre></div>' +
      '  </div>' +
      '</div>';
  }

  function createQuestionCard(q) {
    const card = document.createElement('article');
    card.className = 'question-card';
    card.id = 'question-' + q.number;

    const tablePillsHtml = (q.tables_used || []).map(function (t) {
      return '<button type="button" class="table-pill" data-table="' + escapeHtml(t) + '">' + escapeHtml(t) + '</button>';
    }).join(' ');

    const dbBadgeClass = 'db-badge db-' + escapeHtml(q.db_name);

    card.innerHTML =
      '<aside class="q-info-col">' +
      '  <h2 class="q-number">Question ' + q.number + '</h2>' +
      '  <span class="q-status" id="status-' + q.id + '">Not yet answered</span>' +
      '  <div class="q-meta-line" id="mark-' + q.id + '">Điểm câu: 0.00 / 1.00</div>' +
      '  <div class="q-meta-line" id="penalty-' + q.id + '">Penalty hiện tại: 0%</div>' +
      '  <div class="q-meta-line">Mã: <code>' + escapeHtml(q.code) + '</code></div>' +
      '  <div class="q-meta-line" id="attempts-' + q.id + '">Số lần Check: 0</div>' +
      '  <div><span class="' + dbBadgeClass + '">' + escapeHtml(q.db_name) + '</span></div>' +
      '  <div><span class="topic-badge">' + escapeHtml(q.topic) + '</span></div>' +
      '  <div><span class="diff-badge diff-' + escapeHtml(q.difficulty) + '">' + escapeHtml(q.difficulty) + '</span></div>' +
      '</aside>' +
      '<section class="q-body-col">' +
      '  <p class="prompt-line"><span class="prompt-tag">[VN]</span> ' + escapeHtml(q.prompt_vn) + '</p>' +
      '  <p class="prompt-line"><span class="prompt-tag">[EN]</span> ' + escapeHtml(q.prompt_en) + '</p>' +
      '  <div class="tables-row"><span class="tables-label">• Database:</span> <span class="' + dbBadgeClass + '" style="margin-top:0;">' + escapeHtml(q.db_name) + '</span> <span class="tables-label" style="margin-left:6px;">• Tables:</span> ' + tablePillsHtml + '</div>' +
      '  <div class="section-heading">For example:</div>' +
      '  <table class="example-table">' +
      '    <thead><tr><th>Test</th><th>Result</th></tr></thead>' +
      '    <tbody><tr><td class="test-col">-- Test 1</td><td><pre class="ascii-pre">' + escapeHtml(q.expected_preview) + '</pre></td></tr></tbody>' +
      '  </table>' +
      '  <div class="section-heading">Answer: <span class="penalty-note">(penalty regime: 33.3, 66.7, ... %)</span></div>' +
      '  <div class="sql-editor-wrap">' +
      '    <div class="sql-gutter" aria-hidden="true"><div>1</div><div>2</div><div>3</div><div>4</div><div>5</div><div>6</div><div>7</div></div>' +
      '    <div class="sql-code-stage">' +
      '      <pre class="sql-highlight" aria-hidden="true"></pre>' +
      '      <textarea class="sql-textarea" spellcheck="false" autocomplete="off" autocorrect="off" autocapitalize="off" placeholder="-- Nhập câu lệnh SQL trên database ' + escapeHtml(q.db_name) + ' (Ctrl/Cmd + Enter để Check)..."></textarea>' +
      '    </div>' +
      '  </div>' +
      '  <div class="q-actions">' +
      '    <button type="button" class="btn btn-primary btn-check">Check</button>' +
      '    <button type="button" class="btn btn-secondary btn-run">▶ Chạy thử</button>' +
      '    <button type="button" class="btn btn-ghost btn-hint">💡 Gợi ý</button>' +
      '    <button type="button" class="btn btn-ghost btn-solution">📖 Xem đáp án mẫu</button>' +
      '    <button type="button" class="btn btn-ghost btn-clear">Xóa</button>' +
      '  </div>' +
      '  <div class="q-extra-box hint-box hidden"><strong>Gợi ý:</strong> ' + formatInlineCode(q.hint_vn) + '</div>' +
      '  <div class="q-extra-box solution-box hidden">' +
      '    <div class="solution-box-header">' +
      '      <strong>Đáp án mẫu tham khảo (' + escapeHtml(q.db_name) + ')</strong>' +
      '      <button type="button" class="btn btn-outline btn-copy-sol" style="height:26px;font-size:12px;">Chép vào ô Answer</button>' +
      '    </div>' +
      '    <pre class="solution-pre">' + escapeHtml(q.solution_sql) + '</pre>' +
      '    <p class="solution-exp">' + formatInlineCode(q.explanation_vn) + '</p>' +
      '  </div>' +
      '  <div class="result-panel hidden"></div>' +
      '</section>';

    const textarea = card.querySelector('.sql-textarea');
    const highlightEl = card.querySelector('.sql-highlight');
    const gutterEl = card.querySelector('.sql-gutter');
    const btnCheck = card.querySelector('.btn-check');
    const btnRun = card.querySelector('.btn-run');
    const btnHint = card.querySelector('.btn-hint');
    const btnSolution = card.querySelector('.btn-solution');
    const btnClear = card.querySelector('.btn-clear');
    const btnCopySol = card.querySelector('.btn-copy-sol');
    const hintBox = card.querySelector('.hint-box');
    const solutionBox = card.querySelector('.solution-box');
    const resultPanel = card.querySelector('.result-panel');

    syncEditor(textarea, highlightEl, gutterEl);

    textarea.addEventListener('input', function () {
      syncEditor(textarea, highlightEl, gutterEl);
    });

    textarea.addEventListener('keydown', function (e) {
      if (state.submitted) return;
      if (e.key === 'Tab') {
        e.preventDefault();
        const start = textarea.selectionStart;
        const end = textarea.selectionEnd;
        textarea.value = textarea.value.substring(0, start) + '  ' + textarea.value.substring(end);
        textarea.selectionStart = textarea.selectionEnd = start + 2;
        syncEditor(textarea, highlightEl, gutterEl);
      } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
        e.preventDefault();
        btnCheck.click();
      }
    });

    card.querySelectorAll('.table-pill').forEach(function (pill) {
      pill.addEventListener('click', function () {
        openSchemaDrawer(q.db_name, pill.getAttribute('data-table'));
      });
    });

    btnHint.addEventListener('click', function () {
      hintBox.classList.toggle('hidden');
    });

    btnSolution.addEventListener('click', function () {
      solutionBox.classList.toggle('hidden');
    });

    btnCopySol.addEventListener('click', function () {
      if (state.submitted) return;
      textarea.value = q.solution_sql;
      syncEditor(textarea, highlightEl, gutterEl);
      textarea.focus();
    });

    btnClear.addEventListener('click', function () {
      if (state.submitted) return;
      textarea.value = '';
      syncEditor(textarea, highlightEl, gutterEl);
      resultPanel.classList.add('hidden');
      textarea.focus();
    });

    btnRun.addEventListener('click', async function () {
      if (state.submitted) return;
      btnRun.disabled = true;
      btnRun.textContent = 'Đang chạy...';
      try {
        const data = await window.SqlExamEngine.runReadonly(q.db_name, textarea.value);
        renderResultPanel(resultPanel, data, true, 0);
      } catch (err) {
        renderResultPanel(resultPanel, {
          ok: false,
          summary_vn: 'Lỗi chạy truy vấn SQL trên trình duyệt.',
          diagnostics: [err.message]
        }, true, 0);
      } finally {
        btnRun.disabled = state.submitted;
        btnRun.textContent = '▶ Chạy thử';
      }
    });

    btnCheck.addEventListener('click', async function () {
      if (state.submitted) return;
      btnCheck.disabled = true;
      btnCheck.textContent = 'Đang chấm...';
      try {
        const data = await window.SqlExamEngine.grade(q.id, textarea.value);
        if (state.submitted) return;

        const prev = state.results[q.id] || { passed: false, attempts: 0, wrongChecks: 0, mark: 0 };
        let nextWrong = prev.wrongChecks;
        let nextPassed = prev.passed;
        let nextMark = prev.mark;

        if (!prev.passed) {
          if (data.passed) {
            nextPassed = true;
            nextMark = calcEarnedMark(prev.wrongChecks);
          } else {
            nextWrong = prev.wrongChecks + 1;
            nextMark = 0;
          }
        }

        state.results[q.id] = {
          passed: nextPassed,
          attempts: prev.attempts + 1,
          wrongChecks: nextWrong,
          mark: nextMark
        };

        const penPct = calcPenaltyPct(nextWrong);
        const statusEl = document.getElementById('status-' + q.id);
        const markEl = document.getElementById('mark-' + q.id);
        const penaltyEl = document.getElementById('penalty-' + q.id);
        const attemptsEl = document.getElementById('attempts-' + q.id);

        statusEl.classList.remove('passed', 'failed');
        statusEl.classList.add(data.passed ? 'passed' : 'failed');
        statusEl.textContent = data.passed ? 'Correct' : 'Incorrect';
        markEl.textContent = 'Điểm câu: ' + nextMark.toFixed(2) + ' / 1.00';
        penaltyEl.textContent = 'Penalty hiện tại: ' + penPct + '%';
        attemptsEl.textContent = 'Số lần Check: ' + state.results[q.id].attempts +
          (nextWrong > 0 ? ' (' + nextWrong + ' sai)' : '');

        renderResultPanel(resultPanel, data, false, data.passed ? nextMark : 0);
        updateScoreAndNav();
      } catch (err) {
        renderResultPanel(resultPanel, {
          passed: false,
          summary_vn: 'Không thể chạy SQLite WASM để chấm bài.',
          diagnostics: [err.message],
          expected_ascii: '',
          got_ascii: '',
          expected_row_count: 0,
          got_row_count: 0,
          row_diffs: []
        }, false, 0);
      } finally {
        btnCheck.disabled = state.submitted;
        btnCheck.textContent = 'Check';
      }
    });

    return card;
  }

  async function loadExam() {
    const selectedDb = els.dbSelect.value || 'ALL';
    const selectedTopic = els.topicSelect.value || 'ALL';
    state.examRequestSeq += 1;
    const reqId = state.examRequestSeq;

    stopTimer();
    state.submitted = false;
    state.results = {};
    els.summaryCard.classList.add('hidden');
    els.submitBar.classList.add('hidden');
    els.confirmModal.classList.add('hidden');
    els.btnSubmitExam.disabled = false;
    els.btnNavSubmit.disabled = false;
    els.loadingBanner.classList.remove('hidden');
    els.loadingBanner.textContent = 'Đang tải bộ đề 15 câu ngẫu nhiên từ ngân hàng 500 câu hỏi...';
    els.questionsContainer.innerHTML = '';
    els.navPills.innerHTML = '';

    try {
      const data = await window.SqlExamEngine.sampleExam(selectedDb, selectedTopic);
      if (reqId !== state.examRequestSeq) return;

      els.questionsContainer.innerHTML = '';
      els.navPills.innerHTML = '';
      state.questions = data.questions || [];
      const dc = data.db_counts || {};
      els.bankInfo.textContent =
        'Ngân hàng: ' + data.total_bank_size + ' câu (DW2019: ' + (dc.AdventureWorksDW2019 || 0) +
        ' • adventureworks: ' + (dc.adventureworks || 0) +
        ' • DW2020: ' + (dc.AdventureWorksDW2020 || 0) +
        ' • JOIN: ' + (data.join_percent || 0) + '%)';

      if (els.topicSelect.options.length <= 2 && Array.isArray(data.topics)) {
        data.topics.forEach(function (t) {
          const opt = document.createElement('option');
          opt.value = t;
          opt.textContent = 'Chủ đề: ' + t;
          els.topicSelect.appendChild(opt);
        });
        els.topicSelect.value = selectedTopic;
      }

      state.questions.forEach(function (q) {
        const pill = document.createElement('button');
        pill.type = 'button';
        pill.className = 'nav-pill';
        pill.textContent = String(q.number);
        pill.title = 'Câu ' + q.number + ' (' + q.db_name + ' • ' + q.topic + ')';
        pill.addEventListener('click', function () {
          const target = document.getElementById('question-' + q.number);
          if (target) {
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
        els.navPills.appendChild(pill);

        els.questionsContainer.appendChild(createQuestionCard(q));
      });

      els.loadingBanner.classList.add('hidden');
      els.submitBar.classList.remove('hidden');
      updateScoreAndNav();
      startTimer();

      // Prewarm sql.js WASM silently in background
      window.SqlExamEngine.prewarm().catch(function () {});
    } catch (err) {
      if (reqId !== state.examRequestSeq) return;
      els.loadingBanner.textContent = 'Lỗi tải dữ liệu đề thi: ' + err.message;
    }
  }

  async function ensureSchemaLoaded() {
    if (state.schemasByDb) return state.schemasByDb;
    state.schemasByDb = await window.SqlExamEngine.getSchemas();
    return state.schemasByDb;
  }

  function renderSchemaDbAndTable(dbName, tableName) {
    if (!state.schemasByDb) return;
    const dbNames = Object.keys(state.schemasByDb);
    const activeDb = state.schemasByDb[dbName] ? dbName : dbNames[0];
    state.activeSchemaDb = activeDb;

    els.schemaDbTabs.innerHTML = dbNames.map(function (dn) {
      const cls = dn === activeDb ? 'schema-db-tab active' : 'schema-db-tab';
      const count = (state.schemasByDb[dn] || []).length;
      return '<button type="button" class="' + cls + '" data-db="' + escapeHtml(dn) + '">' +
        escapeHtml(dn) + ' (' + count + ' bảng)</button>';
    }).join('');

    els.schemaDbTabs.querySelectorAll('.schema-db-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        renderSchemaDbAndTable(btn.getAttribute('data-db'), null);
      });
    });

    const tables = state.schemasByDb[activeDb] || [];
    if (tables.length === 0) {
      els.schemaTabs.innerHTML = '';
      els.schemaContent.innerHTML = '<p>Không có bảng nào.</p>';
      return;
    }

    const tbl = tables.find(function (t) { return t.name === tableName; }) || tables[0];
    state.activeSchemaTable = tbl.name;

    els.schemaTabs.innerHTML = tables.map(function (t) {
      const cls = t.name === tbl.name ? 'schema-tab active' : 'schema-tab';
      return '<button type="button" class="' + cls + '" data-tbl="' + escapeHtml(t.name) + '">' +
        escapeHtml(t.name) + ' (' + t.row_count + ')</button>';
    }).join('');

    els.schemaTabs.querySelectorAll('.schema-tab').forEach(function (btn) {
      btn.addEventListener('click', function () {
        renderSchemaDbAndTable(activeDb, btn.getAttribute('data-tbl'));
      });
    });

    const colsRows = tbl.columns.map(function (c) {
      const badges = [];
      if (c.pk) badges.push('<span class="key-badge key-pk">PK</span>');
      if (c.fk) badges.push('<span class="key-badge key-fk">FK → ' + escapeHtml(c.fk) + '</span>');
      return '<tr><td><code>' + escapeHtml(c.name) + '</code></td><td>' + escapeHtml(c.type) +
        '</td><td>' + (c.notnull ? 'NOT NULL' : 'NULL') + '</td><td>' + badges.join(' ') + '</td></tr>';
    }).join('');

    const sampleHead = (tbl.sample_columns || []).map(function (c) {
      return '<th>' + escapeHtml(c) + '</th>';
    }).join('');
    const sampleBody = (tbl.sample_rows || []).map(function (row) {
      const cells = (tbl.sample_columns || []).map(function (c) {
        const val = row[c] === null || row[c] === undefined ? '<em>NULL</em>' : escapeHtml(row[c]);
        return '<td>' + val + '</td>';
      }).join('');
      return '<tr>' + cells + '</tr>';
    }).join('');

    els.schemaContent.innerHTML =
      '<h3 style="margin:0 0 8px;">[' + escapeHtml(activeDb) + '] Bảng <code>' + escapeHtml(tbl.name) + '</code> (' + tbl.row_count + ' dòng)</h3>' +
      '<table class="schema-data-table"><thead><tr><th>Cột</th><th>Kiểu</th><th>Null</th><th>Khóa</th></tr></thead><tbody>' +
      colsRows + '</tbody></table>' +
      '<h4 style="margin:12px 0 6px;">Dữ liệu mẫu (5 dòng đầu)</h4>' +
      '<div style="overflow-x:auto;"><table class="schema-data-table"><thead><tr>' + sampleHead + '</tr></thead><tbody>' +
      sampleBody + '</tbody></table></div>';
  }

  async function openSchemaDrawer(initialDb, initialTable) {
    els.schemaBackdrop.classList.remove('hidden');
    els.schemaDrawer.classList.remove('hidden');
    els.schemaContent.innerHTML = '<p>Đang tải schema 3 database...</p>';
    try {
      const schemas = await ensureSchemaLoaded();
      const targetDb = initialDb || state.activeSchemaDb || Object.keys(schemas)[0];
      renderSchemaDbAndTable(targetDb, initialTable || null);
    } catch (err) {
      els.schemaContent.innerHTML = '<p>Lỗi tải schema: ' + escapeHtml(err.message) + '</p>';
    }
  }

  function closeSchemaDrawer() {
    els.schemaBackdrop.classList.add('hidden');
    els.schemaDrawer.classList.add('hidden');
  }

  els.btnNewExam.addEventListener('click', loadExam);
  els.btnSummaryNew.addEventListener('click', function () {
    window.scrollTo({ top: 0, behavior: 'smooth' });
    loadExam();
  });
  els.btnSubmitExam.addEventListener('click', requestSubmitExam);
  els.btnNavSubmit.addEventListener('click', requestSubmitExam);
  els.btnCancelSubmit.addEventListener('click', function () {
    els.confirmModal.classList.add('hidden');
  });
  els.btnConfirmSubmit.addEventListener('click', function () {
    finalizeExam(false);
  });
  els.dbSelect.addEventListener('change', loadExam);
  els.topicSelect.addEventListener('change', loadExam);
  els.btnSchema.addEventListener('click', function () { openSchemaDrawer(null, null); });
  els.btnCloseSchema.addEventListener('click', closeSchemaDrawer);
  els.schemaBackdrop.addEventListener('click', closeSchemaDrawer);

  loadExam();
})();

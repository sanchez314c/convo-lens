// =============================================================================
// ConvoLens - Renderer Application (v2.0)
// Database-backed client with async IPC queries. No embedded parsers.
// All parsing and indexing happens in the main process via SQLite + FTS5.
// Runs in Electron renderer with contextIsolation.
// =============================================================================

(function () {
  'use strict';

  // --- Utility Functions -----------------------------------------------------

  let _idCounter = 0;

  function generateId() {
    return 'cv_' + Date.now().toString(36) + '_' + (++_idCounter).toString(36);
  }

  function escapeHtml(str) {
    if (!str) return '';
    return str
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function truncate(str, len) {
    if (!str) return '';
    if (str.length <= len) return str;
    return str.slice(0, len) + '\u2026';
  }

  function formatDate(isoString) {
    if (!isoString) return '';
    try {
      var d = new Date(isoString);
      if (isNaN(d.getTime())) return '';
      var months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
      return months[d.getMonth()] + ' ' + d.getDate() + ', ' + d.getFullYear();
    } catch (_) {
      return '';
    }
  }

  function formatTime(isoString) {
    if (!isoString) return '';
    try {
      var d = new Date(isoString);
      if (isNaN(d.getTime())) return '';
      var hours = d.getHours();
      var minutes = d.getMinutes().toString().padStart(2, '0');
      var ampm = hours >= 12 ? 'PM' : 'AM';
      hours = hours % 12 || 12;
      return hours + ':' + minutes + ' ' + ampm;
    } catch (_) {
      return '';
    }
  }

  function formatDuration(startISO, endISO) {
    if (!startISO || !endISO) return '';
    try {
      var ms = new Date(endISO).getTime() - new Date(startISO).getTime();
      if (isNaN(ms) || ms < 0) return '';
      if (ms < 1000) return ms + 'ms';
      return (ms / 1000).toFixed(1) + 's';
    } catch (_) {
      return '';
    }
  }

  function highlightText(text, query) {
    if (!query || !text) return escapeHtml(text);
    var escaped = escapeHtml(text);
    var terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    var result = escaped;
    for (var i = 0; i < terms.length; i++) {
      var escapedTerm = terms[i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      var regex = new RegExp('(' + escapedTerm + ')', 'gi');
      result = result.replace(regex, '<mark>$1</mark>');
    }
    return result;
  }

  function debounce(fn, ms) {
    var timer = null;
    return function () {
      var args = arguments;
      var self = this;
      if (timer !== null) clearTimeout(timer);
      timer = setTimeout(function () {
        timer = null;
        fn.apply(self, args);
      }, ms);
    };
  }

  // --- Lightweight Markdown Renderer (with LRU cache) -----------------------

  var _mdCache = new Map();
  var _mdCacheMaxSize = 500;

  function renderMarkdown(text) {
    if (!text) return '';

    // Check cache first
    var cached = _mdCache.get(text);
    if (cached !== undefined) return cached;

    var html = text;

    // Normalize line endings
    html = html.replace(/\r\n/g, '\n').replace(/\r/g, '\n');

    // Extract code blocks first to protect them from other transformations
    var codeBlocks = [];
    html = html.replace(/```(\w*)\n([\s\S]*?)```/g, function (_match, lang, code) {
      var idx = codeBlocks.length;
      var langLabel = lang ? '<span class="code-lang">' + escapeHtml(lang) + '</span>' : '';
      codeBlocks.push(
        '<div class="code-block-wrapper">' + langLabel +
        '<pre><code>' + escapeHtml(code.replace(/\n$/, '')) + '</code></pre></div>'
      );
      return '\x00CODEBLOCK_' + idx + '\x00';
    });

    // Extract inline code to protect from other transformations
    var inlineCodes = [];
    html = html.replace(/`([^`\n]+)`/g, function (_match, code) {
      var idx = inlineCodes.length;
      inlineCodes.push('<code>' + escapeHtml(code) + '</code>');
      return '\x00INLINE_' + idx + '\x00';
    });

    // Escape HTML in remaining text
    html = escapeHtml(html);

    // Horizontal rules (before headers to avoid conflicts)
    html = html.replace(/^(---|\*\*\*|___)\s*$/gm, '<hr>');

    // Headers
    html = html.replace(/^######\s+(.+)$/gm, '<h6>$1</h6>');
    html = html.replace(/^#####\s+(.+)$/gm, '<h5>$1</h5>');
    html = html.replace(/^####\s+(.+)$/gm, '<h4>$1</h4>');
    html = html.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>');
    html = html.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>');
    html = html.replace(/^#\s+(.+)$/gm, '<h1>$1</h1>');

    // Bold + Italic (must be before bold and italic individually)
    html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>');
    html = html.replace(/___(.+?)___/g, '<strong><em>$1</em></strong>');

    // Bold
    html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>');
    html = html.replace(/__(.+?)__/g, '<strong>$1</strong>');

    // Italic
    html = html.replace(/\*(.+?)\*/g, '<em>$1</em>');
    html = html.replace(/_(.+?)_/g, '<em>$1</em>');

    // Strikethrough
    html = html.replace(/~~(.+?)~~/g, '<del>$1</del>');

    // Links [text](url)
    html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g,
      '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');

    // Images ![alt](url)
    html = html.replace(/!\[([^\]]*)\]\(([^)]+)\)/g,
      '<img src="$2" alt="$1" class="md-image">');

    // Tables
    html = html.replace(
      /^(\|.+\|)\n(\|[\s:|-]+\|)\n((?:\|.+\|\n?)*)/gm,
      function (_match, headerRow, _separatorRow, bodyRows) {
        var headers = headerRow.split('|').filter(function (c) { return c.trim(); });
        var table = '<table><thead><tr>';
        for (var i = 0; i < headers.length; i++) {
          table += '<th>' + headers[i].trim() + '</th>';
        }
        table += '</tr></thead><tbody>';
        var rows = bodyRows.trim().split('\n');
        for (var r = 0; r < rows.length; r++) {
          var cells = rows[r].split('|').filter(function (c) { return c.trim(); });
          table += '<tr>';
          for (var c = 0; c < cells.length; c++) {
            table += '<td>' + cells[c].trim() + '</td>';
          }
          table += '</tr>';
        }
        table += '</tbody></table>';
        return table;
      }
    );

    // Blockquotes (multi-line support)
    html = html.replace(/^&gt;\s?(.*)$/gm, '<blockquote>$1</blockquote>');
    // Merge adjacent blockquotes
    html = html.replace(/<\/blockquote>\n<blockquote>/g, '\n');

    // Unordered lists
    html = html.replace(/(^[\t ]*[-*+]\s+.+(?:\n(?:[\t ]*[-*+]\s+.+))*)/gm, function (block) {
      var items = block.split('\n').map(function (line) {
        return '<li>' + line.replace(/^[\t ]*[-*+]\s+/, '') + '</li>';
      }).join('');
      return '<ul>' + items + '</ul>';
    });

    // Ordered lists
    html = html.replace(/(^[\t ]*\d+\.\s+.+(?:\n(?:[\t ]*\d+\.\s+.+))*)/gm, function (block) {
      var items = block.split('\n').map(function (line) {
        return '<li>' + line.replace(/^[\t ]*\d+\.\s+/, '') + '</li>';
      }).join('');
      return '<ol>' + items + '</ol>';
    });

    // Paragraphs: convert double newlines to paragraph breaks
    html = html.replace(/\n{2,}/g, '</p><p>');

    // Single newlines to <br>
    html = html.replace(/\n/g, '<br>');

    // Wrap in paragraph
    html = '<p>' + html + '</p>';

    // Clean up empty paragraphs
    html = html.replace(/<p>\s*<\/p>/g, '');

    // Clean up paragraphs around block elements
    var blockTags = ['h1','h2','h3','h4','h5','h6','hr','blockquote','ul','ol','table','div','pre'];
    for (var t = 0; t < blockTags.length; t++) {
      var tag = blockTags[t];
      var openRegex = new RegExp('<p>\\s*(<' + tag + '[^>]*>)', 'g');
      var closeRegex = new RegExp('(</' + tag + '>)\\s*</p>', 'g');
      var selfCloseRegex = new RegExp('<p>\\s*(<' + tag + '\\s*/?>)\\s*</p>', 'g');
      html = html.replace(openRegex, '$1');
      html = html.replace(closeRegex, '$1');
      html = html.replace(selfCloseRegex, '$1');
    }

    // Restore code blocks
    for (var i = 0; i < codeBlocks.length; i++) {
      html = html.replace('\x00CODEBLOCK_' + i + '\x00', codeBlocks[i]);
    }

    // Restore inline code
    for (var j = 0; j < inlineCodes.length; j++) {
      html = html.replace('\x00INLINE_' + j + '\x00', inlineCodes[j]);
    }

    // Cache the result (evict oldest if cache is full)
    if (_mdCache.size >= _mdCacheMaxSize) {
      var firstKey = _mdCache.keys().next().value;
      _mdCache.delete(firstKey);
    }
    _mdCache.set(text, html);

    return html;
  }

  // --- Application State -----------------------------------------------------

  var state = {
    conversations: [],
    currentConversation: null,
    searchQuery: '',
    searchResults: null,
    sortOrder: 'newest',
    sourceFilter: 'all',
    hideJunk: true,
    hideEval: true,
    settingsOpen: false,
    historianMessages: [],
    historianLoading: false,
    analyticsData: null,
    goals: [],
    editingGoal: null,
    selectedConvIds: new Set(),
    currentChatSessionId: null
  };

  // --- DOM References --------------------------------------------------------

  var dom = {};

  function cacheDom() {
    dom.app = document.getElementById('app');
    dom.sidebar = document.getElementById('sidebar');
    dom.importBtn = document.getElementById('import-btn');
    dom.emptyImportBtn = document.getElementById('empty-import-btn');
    dom.searchInput = document.getElementById('search-input');
    dom.searchStats = document.getElementById('search-stats');
    dom.sortSelect = document.getElementById('sort-select');
    dom.sourceFilter = document.getElementById('source-filter');
    dom.conversationList = document.getElementById('conversation-list');
    dom.statsBar = document.getElementById('stats-bar');
    dom.mainContent = document.getElementById('main-content');
    dom.emptyState = document.getElementById('empty-state');
    dom.conversationView = document.getElementById('conversation-view');
    dom.backBtn = document.getElementById('back-btn');
    dom.convTitle = document.getElementById('conv-title');
    dom.convInfo = document.getElementById('conv-info');
    dom.convAiInfo = document.getElementById('conv-ai-info');
    dom.convSummary = document.getElementById('conv-summary');
    dom.convCategories = document.getElementById('conv-categories');
    dom.convDuplicates = document.getElementById('conv-duplicates');
    dom.messagesContainer = document.getElementById('messages-container');
    dom.importOverlay = document.getElementById('import-overlay');
    dom.importStatus = document.getElementById('import-status');
    dom.progressFill = document.getElementById('progress-fill');
    dom.dropOverlay = document.getElementById('drop-overlay');
    dom.settingsModal = document.getElementById('settings-modal');
    dom.settingsBtn = document.getElementById('settings-btn');
    dom.settingsClose = document.getElementById('settings-close');
    dom.toastContainer = document.getElementById('toast-container');
    dom.sidebarToggle = document.getElementById('sidebar-toggle');
    dom.navImportBtn = document.getElementById('nav-import-btn');
    dom.emptyImportDirBtn = document.getElementById('empty-import-dir-btn');
    dom.aboutBtn = document.getElementById('about-btn');
    dom.aboutOverlay = document.getElementById('about-overlay');
    dom.aboutClose = document.getElementById('about-close');
    dom.winMinimize = document.getElementById('win-minimize');
    dom.winMaximize = document.getElementById('win-maximize');
    dom.winClose = document.getElementById('win-close');
    dom.statusBarText = document.getElementById('status-bar-text');

    // Historian view DOM
    dom.historianView = document.getElementById('historian-view');
    dom.chatView = document.getElementById('chat-view');
    dom.insightsView = document.getElementById('insights-view');
    dom.navChatBtn = document.getElementById('nav-chat-btn');
    dom.navInsightsBtn = document.getElementById('nav-insights-btn');
    dom.navBrowseBtn = document.querySelector('.sidebar-nav-item[data-view="browse"]');
    dom.chatSessionsSidebar = document.getElementById('chat-sessions-sidebar');
    dom.chatSessionsList = document.getElementById('chat-sessions-list');
    dom.chatSessionsCollapse = document.getElementById('chat-sessions-collapse');
    dom.chatSessionsExpand = document.getElementById('chat-sessions-expand');
    dom.chatNewBtn = document.getElementById('chat-new-btn');
    dom.historianInput = document.getElementById('historian-input');
    dom.historianClearBtn = document.getElementById('historian-clear-btn');
    dom.historianMessages = document.getElementById('historian-messages');
    dom.historianEmbedBtn = document.getElementById('historian-embed-btn');
    dom.historianScanBtn = document.getElementById('historian-scan-btn');
    dom.historianEmbedCount = document.getElementById('historian-embed-count');
    dom.historianEmbedTotal = document.getElementById('historian-embed-total');
    dom.historianEmbedBar = document.getElementById('historian-embed-bar');
    dom.historianEmbedProgressText = document.getElementById('historian-embed-progress-text');
    dom.historianInsightCounts = document.getElementById('historian-insight-counts');
    dom.historianThreadList = document.getElementById('historian-thread-list');
    dom.historianThreadCountBadge = document.getElementById('historian-thread-count');
    dom.historianCardsGrid = document.getElementById('historian-cards-grid');

    // Analytics + Goals + Settings extensions
    dom.analyticsView = document.getElementById('analytics-view');
    dom.navAnalyticsBtn = document.getElementById('nav-analytics-btn');
    dom.goalModal = document.getElementById('goal-modal');
    dom.goalsList = document.getElementById('goals-list');
    dom.goalTitleInput = document.getElementById('goal-title-input');
    dom.goalDescInput = document.getElementById('goal-desc-input');
    dom.goalTargetInput = document.getElementById('goal-target-input');
    dom.goalUnitInput = document.getElementById('goal-unit-input');
    dom.goalDeadlineInput = document.getElementById('goal-deadline-input');
    dom.goalStatusSelect = document.getElementById('goal-status-select');
    dom.goalSaveBtn = document.getElementById('goal-save-btn');
    dom.goalDeleteBtn = document.getElementById('goal-delete-btn');
    dom.goalModalClose = document.getElementById('goal-modal-close');
    dom.goalModalTitle = document.getElementById('goal-modal-title');
    dom.trayEnabledToggle = document.getElementById('tray-enabled-toggle');
    dom.importHistoryList = document.getElementById('import-history-list');
    dom.aboutVersions = document.getElementById('about-versions');
    dom.aboutGithubLink = document.getElementById('about-github-link');
    dom.reprocessAllBtn = document.getElementById('reprocess-all-btn');
    dom.reprocessStatus = document.getElementById('reprocess-status');
  }

  // --- Toast Notifications ---------------------------------------------------

  function showToast(message, type, duration) {
    type = type || 'info';
    duration = duration || 4000;
    var container = dom.toastContainer;
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
      dom.toastContainer = container;
    }

    var toast = document.createElement('div');
    toast.className = 'toast toast-' + type;
    toast.textContent = message;
    container.appendChild(toast);

    // Trigger show animation
    requestAnimationFrame(function () {
      toast.classList.add('toast-visible');
    });

    setTimeout(function () {
      toast.classList.remove('toast-visible');
      toast.classList.add('toast-hiding');
      setTimeout(function () {
        if (toast.parentNode) toast.parentNode.removeChild(toast);
      }, 300);
    }, duration);
  }

  // --- Import Handling -------------------------------------------------------

  function showImportOverlay(message) {
    dom.importStatus.textContent = message || 'Importing...';
    dom.progressFill.style.width = '0%';
    dom.importOverlay.classList.remove('hidden');
  }

  function updateImportProgress(current, total, filename) {
    var pct = total > 0 ? Math.round((current / total) * 100) : 0;
    dom.progressFill.style.width = pct + '%';
    dom.importStatus.textContent = 'Processing ' + (filename || '') + ' (' + current + '/' + total + ')';
  }

  function hideImportOverlay() {
    dom.importOverlay.classList.add('hidden');
  }

  async function handleFilesImported(importResult) {
    hideImportOverlay();

    if (!importResult) return;

    var inserted = importResult.inserted || 0;
    var duplicates = importResult.duplicates || 0;
    var errors = importResult.errors || 0;
    var total = importResult.total || (inserted + duplicates + errors);

    // Build status message
    var parts = [];
    if (inserted > 0) parts.push(inserted + ' imported');
    if (duplicates > 0) parts.push(duplicates + ' duplicate' + (duplicates !== 1 ? 's' : '') + ' skipped');
    if (errors > 0) parts.push(errors + ' error' + (errors !== 1 ? 's' : ''));

    if (parts.length === 0) parts.push('No conversations found');
    // Always show the import report modal
    setTimeout(function () {
      showImportReport({
        inserted: inserted,
        duplicates: duplicates,
        errors: errors,
        total: total,
        errorDetails: (importResult.errorDetails || []).slice(0, 50)
      });
    }, 100);

    // Refresh everything from DB
    if (inserted > 0) {
      dom.emptyState.classList.add('hidden');
      await refreshList();
      await updateStatsBar();
      await updateSourceFilterDropdown();
      // After import, default back to insights view
      if (!state.currentConversation && state.switchView) {
        state.switchView('insights');
      }
    }
  }

  // --- Source Filter Dropdown ------------------------------------------------

  async function updateSourceFilterDropdown() {
    if (!window.electronAPI || !window.electronAPI.dbGetSources) return;

    try {
      var sources = await window.electronAPI.dbGetSources();
      if (!Array.isArray(sources)) return;

      var currentValue = dom.sourceFilter.value;

      // Clear existing options except "All Sources"
      while (dom.sourceFilter.options.length > 1) {
        dom.sourceFilter.remove(1);
      }

      sources.sort();
      for (var i = 0; i < sources.length; i++) {
        var opt = document.createElement('option');
        opt.value = sources[i];
        opt.textContent = sources[i];
        dom.sourceFilter.appendChild(opt);
      }

      // Restore previous selection if still valid
      if (sources.indexOf(currentValue) !== -1) {
        dom.sourceFilter.value = currentValue;
      }
    } catch (err) {
      console.error('Failed to load sources:', err);
    }
  }

  // --- Stats Bar -------------------------------------------------------------

  async function updateStatsBar() {
    if (!window.electronAPI || !window.electronAPI.dbGetStats) {
      dom.statsBar.textContent = 'No conversations loaded';
      return;
    }

    try {
      var stats = await window.electronAPI.dbGetStats();
      if (!stats || stats.conversationCount === 0) {
        dom.statsBar.textContent = 'No conversations loaded';
        return;
      }

      var parts = [];
      parts.push(stats.conversationCount.toLocaleString() + ' conversation' + (stats.conversationCount !== 1 ? 's' : ''));
      parts.push(stats.messageCount.toLocaleString() + ' message' + (stats.messageCount !== 1 ? 's' : ''));

      var sourceCount = Array.isArray(stats.sources) ? stats.sources.length : 0;
      if (sourceCount > 1) {
        parts.push(sourceCount + ' source' + (sourceCount !== 1 ? 's' : ''));
      }

      dom.statsBar.textContent = parts.join(' \u00b7 ');
      updateStatusBarConversationCount(stats.conversationCount);
    } catch (err) {
      console.error('Failed to load stats:', err);
      dom.statsBar.textContent = 'Error loading stats';
    }
  }

  // --- Refresh List (async DB-backed) ----------------------------------------

  async function refreshList() {
    if (state.searchQuery) {
      await handleSearch(state.searchQuery);
    } else {
      try {
        var conversations = await window.electronAPI.dbGetConversations({
          sort: state.sortOrder,
          source: state.sourceFilter !== 'all' ? state.sourceFilter : null,
          hideJunk: state.hideJunk,
          hideEval: state.hideEval,
          limit: 500
        });
        state.conversations = conversations || [];
        renderConversationList(state.conversations);
      } catch (err) {
        console.error('Failed to refresh list:', err);
        state.conversations = [];
        renderConversationList([]);
      }
    }
  }

  // --- Conversation List Rendering -------------------------------------------

  function renderConversationList(conversations, isSearchEmpty) {
    dom.conversationList.innerHTML = '';

    if (!conversations || conversations.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = isSearchEmpty ? 'No matching conversations' : 'No conversations';
      dom.conversationList.appendChild(empty);
      return;
    }

    var fragment = document.createDocumentFragment();

    for (var i = 0; i < conversations.length; i++) {
      var conv = conversations[i];

      var el = document.createElement('div');
      el.className = 'conversation-item';
      if (state.currentConversation && state.currentConversation.id === conv.id) {
        el.classList.add('active');
      }
      if (state.selectedConvIds && state.selectedConvIds.has(conv.id)) {
        el.classList.add('selected');
      }
      el.dataset.id = conv.id;

      // Multi-select checkbox (visible on hover or when any selected)
      var checkbox = document.createElement('span');
      checkbox.className = 'conv-checkbox';
      if (state.selectedConvIds && state.selectedConvIds.has(conv.id)) {
        checkbox.classList.add('checked');
      }
      (function (convId) {
        checkbox.addEventListener('click', function (e) {
          e.stopPropagation();
          if (!state.selectedConvIds) state.selectedConvIds = new Set();
          if (state.selectedConvIds.has(convId)) {
            state.selectedConvIds.delete(convId);
          } else {
            state.selectedConvIds.add(convId);
          }
          renderConversationList(state.conversations);
          updateMultiSelectBar();
        });
      })(conv.id);
      el.appendChild(checkbox);

      // Title
      var titleEl = document.createElement('div');
      titleEl.className = 'conv-item-title';
      titleEl.textContent = truncate(conv.title, 60);
      el.appendChild(titleEl);

      // Meta line: date + message count
      var metaEl = document.createElement('div');
      metaEl.className = 'conv-item-meta';

      var dateStr = formatDate(conv.created_at || conv.modified_at);
      var msgCount = (conv.message_count || 0) + ' msg' + ((conv.message_count || 0) !== 1 ? 's' : '');

      var metaParts = [];
      if (dateStr) metaParts.push(dateStr);
      metaParts.push(msgCount);
      metaEl.textContent = metaParts.join(' \u00b7 ');

      // Model badge
      if (conv.model) {
        var badge = document.createElement('span');
        badge.className = 'model-badge';
        badge.textContent = conv.model;
        metaEl.appendChild(badge);
      }

      // Source badge
      if (conv.source && conv.source !== 'JSON') {
        var sourceBadge = document.createElement('span');
        sourceBadge.className = 'source-badge source-' + conv.source.toLowerCase();
        sourceBadge.textContent = conv.source;
        metaEl.appendChild(sourceBadge);
      }

      // Star badge
      if (conv.starred) {
        var starBadge = document.createElement('span');
        starBadge.className = 'star-badge';
        starBadge.textContent = '\u2605';
        metaEl.appendChild(starBadge);
      }

      // AI analysis badge
      if (conv.has_analysis) {
        var aiBadge = document.createElement('span');
        aiBadge.className = 'ai-badge';
        aiBadge.textContent = 'AI';
        metaEl.appendChild(aiBadge);
      }

      // Duplicate indicator
      if (conv.is_duplicate) {
        var dupBadge = document.createElement('span');
        dupBadge.className = 'dup-badge';
        dupBadge.textContent = 'DUP';
        metaEl.appendChild(dupBadge);
      }

      el.appendChild(metaEl);

      // Click handler (closure for conv id)
      el.addEventListener('click', (function (convId) {
        return function () {
          loadConversation(convId);
        };
      })(conv.id));

      // Right-click context menu
      (function (convId, convTitle) {
        el.addEventListener('contextmenu', function (e) {
          e.preventDefault();
          showConvContextMenu(e.clientX, e.clientY, convId, convTitle);
        });
      })(conv.id, conv.title);

      fragment.appendChild(el);
    }

    dom.conversationList.appendChild(fragment);
  }

  // --- Conversation Context Menu & Multi-Select -----------------------------

  function showConvContextMenu(x, y, convId, convTitle) {
    closeConvContextMenu();

    var menu = document.createElement('div');
    menu.id = 'conv-context-menu';
    menu.className = 'context-menu';
    menu.style.cssText = 'position:fixed;left:' + x + 'px;top:' + y + 'px;z-index:10000;';

    var selectItem = document.createElement('div');
    selectItem.className = 'context-menu-item';
    selectItem.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg> Select';
    selectItem.addEventListener('click', function () {
      closeConvContextMenu();
      if (!state.selectedConvIds) state.selectedConvIds = new Set();
      state.selectedConvIds.add(convId);
      renderConversationList(state.conversations);
      updateMultiSelectBar();
    });
    menu.appendChild(selectItem);

    document.body.appendChild(menu);

    // Click outside to close
    setTimeout(function () {
      document.addEventListener('click', closeConvContextMenu, { once: true });
    }, 10);
  }

  function closeConvContextMenu() {
    var existing = document.getElementById('conv-context-menu');
    if (existing) existing.remove();
  }

  function updateMultiSelectBar() {
    var existing = document.getElementById('multi-select-bar');
    var count = state.selectedConvIds ? state.selectedConvIds.size : 0;

    if (count === 0) {
      if (existing) existing.remove();
      return;
    }

    if (!existing) {
      existing = document.createElement('div');
      existing.id = 'multi-select-bar';
      existing.className = 'multi-select-bar';
      document.body.appendChild(existing);
    }

    existing.innerHTML = '';

    var label = document.createElement('span');
    label.className = 'multi-select-count';
    label.textContent = count + ' selected';
    existing.appendChild(label);

    var delBtn = document.createElement('button');
    delBtn.className = 'multi-select-btn multi-select-btn-danger';
    delBtn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M6 19c0 1.1.9 2 2 2h8c1.1 0 2-.9 2-2V7H6v12zM19 4h-3.5l-1-1h-5l-1 1H5v2h14V4z"/></svg> Delete';
    delBtn.addEventListener('click', async function () {
      if (!confirm('Delete ' + count + ' conversations? This cannot be undone.')) return;
      var ids = Array.from(state.selectedConvIds);
      var deleted = 0, failed = 0;
      for (var i = 0; i < ids.length; i++) {
        try {
          var r = await window.electronAPI.dbDeleteConversation(ids[i]);
          if (r && r.ok) deleted++; else failed++;
        } catch (_) { failed++; }
      }
      state.selectedConvIds.clear();
      showToast(deleted + ' deleted' + (failed > 0 ? ', ' + failed + ' failed' : ''), failed > 0 ? 'error' : 'success');
      await refreshList();
      await updateStatsBar();
      updateMultiSelectBar();
    });
    existing.appendChild(delBtn);

    var clearBtn = document.createElement('button');
    clearBtn.className = 'multi-select-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.addEventListener('click', function () {
      state.selectedConvIds.clear();
      renderConversationList(state.conversations);
      updateMultiSelectBar();
    });
    existing.appendChild(clearBtn);
  }

  // --- Search Results Rendering ----------------------------------------------

  function renderSearchResults(results) {
    dom.conversationList.innerHTML = '';

    if (!results || results.length === 0) {
      var empty = document.createElement('div');
      empty.className = 'list-empty';
      empty.textContent = 'No matching conversations';
      dom.conversationList.appendChild(empty);
      return;
    }

    var fragment = document.createDocumentFragment();

    for (var i = 0; i < results.length; i++) {
      var result = results[i];

      var el = document.createElement('div');
      el.className = 'conversation-item';
      if (state.currentConversation && state.currentConversation.id === result.id) {
        el.classList.add('active');
      }
      el.dataset.id = result.id;

      // Title with highlighting
      var titleEl = document.createElement('div');
      titleEl.className = 'conv-item-title';
      titleEl.innerHTML = highlightText(truncate(result.title, 60), state.searchQuery);
      el.appendChild(titleEl);

      // Meta line
      var metaEl = document.createElement('div');
      metaEl.className = 'conv-item-meta';

      var dateStr = formatDate(result.created_at || result.modified_at);
      var msgCount = (result.message_count || 0) + ' msg' + ((result.message_count || 0) !== 1 ? 's' : '');
      var metaParts = [];
      if (dateStr) metaParts.push(dateStr);
      metaParts.push(msgCount);
      metaEl.textContent = metaParts.join(' \u00b7 ');

      if (result.model) {
        var badge = document.createElement('span');
        badge.className = 'model-badge';
        badge.textContent = result.model;
        metaEl.appendChild(badge);
      }

      if (result.source && result.source !== 'JSON') {
        var sourceBadge = document.createElement('span');
        sourceBadge.className = 'source-badge source-' + result.source.toLowerCase();
        sourceBadge.textContent = result.source;
        metaEl.appendChild(sourceBadge);
      }

      el.appendChild(metaEl);

      // Search snippet (pre-highlighted from FTS5)
      if (result.snippet) {
        var snippetEl = document.createElement('div');
        snippetEl.className = 'conv-item-snippet';
        // FTS5 snippets are raw conversation text with <mark> tags added.
        // Escape everything, then restore only the <mark> highlight tags.
        snippetEl.innerHTML = escapeHtml(String(result.snippet))
          .replace(/&lt;mark&gt;/g, '<mark>')
          .replace(/&lt;\/mark&gt;/g, '</mark>');
        if (result.sender) {
          var senderTag = document.createElement('span');
          senderTag.className = 'snippet-sender';
          senderTag.textContent = result.sender === 'human' ? 'Human' : result.sender === 'assistant' ? 'Assistant' : result.sender;
          snippetEl.insertBefore(senderTag, snippetEl.firstChild);
        }
        el.appendChild(snippetEl);
      }

      // Click handler
      el.addEventListener('click', (function (convId) {
        return function () {
          loadConversation(convId);
        };
      })(result.id));

      fragment.appendChild(el);
    }

    dom.conversationList.appendChild(fragment);
  }

  // --- Search (async DB-backed) ----------------------------------------------

  async function handleSearch(query) {
    state.searchQuery = query;

    if (!query || !query.trim()) {
      state.searchResults = null;
      dom.searchStats.textContent = '';
      await refreshList();
      return;
    }

    try {
      var searchResult = await window.electronAPI.dbSearch(query, {
        source: state.sourceFilter !== 'all' ? state.sourceFilter : null,
        limit: 100
      });

      if (!searchResult || searchResult.total === 0) {
        state.searchResults = [];
        dom.searchStats.textContent = 'No results';
        renderConversationList([], true);
        return;
      }

      state.searchResults = searchResult.results;
      dom.searchStats.textContent = searchResult.total + ' result' + (searchResult.total !== 1 ? 's' : '');
      renderSearchResults(searchResult.results);
    } catch (err) {
      console.error('Search failed:', err);
      state.searchResults = [];
      dom.searchStats.textContent = 'Search error';
      renderConversationList([], true);
    }
  }

  var debouncedSearch = debounce(function (q) { handleSearch(q); }, 200);

  // --- Message Metadata Parsing ----------------------------------------------

  function parseMessageMeta(msg) {
    var meta = {};
    if (msg.metadata) {
      try {
        meta = typeof msg.metadata === 'string' ? JSON.parse(msg.metadata) : msg.metadata;
      } catch (_) {
        // Invalid JSON, ignore
      }
    }
    return {
      id: msg.id,
      sender: msg.sender,
      text: msg.text,
      timestamp: msg.timestamp,
      model: msg.model || meta.model || null,
      effort: meta.effort || null,
      mode: meta.mode || null,
      thinkingSteps: meta.thinkingSteps || null,
      thinkingStartTime: meta.thinkingStartTime || null,
      thinkingEndTime: meta.thinkingEndTime || null
    };
  }

  // --- Conversation View (async DB-backed) -----------------------------------

  async function loadConversation(id) {
    console.log('[DEBUG] loadConversation called with id:', id);
    try {
      var conv = await window.electronAPI.dbGetConversation(id);
      console.log('[DEBUG] dbGetConversation returned:', conv ? 'conv with ' + (conv.messages ? conv.messages.length : 0) + ' messages' : 'NULL');
      if (!conv) return;

      state.currentConversation = conv;

      // Update sidebar active state
      var items = dom.conversationList.querySelectorAll('.conversation-item');
      for (var i = 0; i < items.length; i++) {
        items[i].classList.toggle('active', items[i].dataset.id === id);
      }

      // Show conversation view, hide all other views
      dom.emptyState.classList.add('hidden');
      if (dom.chatView) dom.chatView.classList.add('hidden');
      if (dom.insightsView) dom.insightsView.classList.add('hidden');
      if (dom.analyticsView) dom.analyticsView.classList.add('hidden');
      dom.conversationView.classList.remove('hidden');
      // Mark Browse nav as active
      var navItems = document.querySelectorAll('.sidebar-nav-item');
      navItems.forEach(function (item) { item.classList.remove('active'); });
      if (dom.navBrowseBtn) dom.navBrowseBtn.classList.add('active');
      console.log('[DEBUG] conversationView hidden?', dom.conversationView.classList.contains('hidden'), 'emptyState hidden?', dom.emptyState.classList.contains('hidden'));
      console.log('[DEBUG] conversationView offsetHeight:', dom.conversationView.offsetHeight, 'offsetWidth:', dom.conversationView.offsetWidth);
      console.log('[DEBUG] conv title:', conv.title, 'messages:', conv.messages ? conv.messages.length : 0);

      // Set header info
      dom.convTitle.textContent = conv.title || 'Untitled';

      var infoParts = [];
      var dateStr = formatDate(conv.created_at || conv.modified_at);
      if (dateStr) infoParts.push(dateStr);
      infoParts.push((conv.message_count || 0) + ' message' + ((conv.message_count || 0) !== 1 ? 's' : ''));
      if (conv.model) infoParts.push(conv.model);
      if (conv.source) infoParts.push(conv.source);
      dom.convInfo.textContent = infoParts.join(' \u00b7 ');

      // Parse message metadata and render messages
      var messages = [];
      if (Array.isArray(conv.messages)) {
        for (var m = 0; m < conv.messages.length; m++) {
          messages.push(parseMessageMeta(conv.messages[m]));
        }
      }
      renderMessages(messages);

      // Render AI analysis if available
      renderAIInfo(conv);

      // Scroll to top
      dom.messagesContainer.scrollTop = 0;
    } catch (err) {
      console.error('[DEBUG] loadConversation ERROR:', err);
      showToast('Failed to load conversation', 'error');
    }
  }

  // --- AI Info Rendering -----------------------------------------------------

  function renderAIInfo(conv) {
    // Clear previous AI info sections
    if (dom.convSummary) dom.convSummary.innerHTML = '';
    if (dom.convCategories) dom.convCategories.innerHTML = '';
    if (dom.convDuplicates) dom.convDuplicates.innerHTML = '';

    var hasContent = false;

    // Show/hide the AI info container
    if (dom.convAiInfo) {
      dom.convAiInfo.classList.add('hidden');
    }

    // Summary
    if (conv.analysis && conv.analysis.summary && dom.convSummary) {
      var summary = conv.analysis.summary;
      var summaryResult = typeof summary.result === 'string' ? summary.result : (summary.result || '');
      if (summaryResult) {
        var summaryEl = document.createElement('div');
        summaryEl.className = 'ai-summary';

        var summaryLabel = document.createElement('div');
        summaryLabel.className = 'ai-info-label';
        summaryLabel.textContent = 'AI Summary';
        summaryEl.appendChild(summaryLabel);

        var summaryText = document.createElement('div');
        summaryText.className = 'ai-info-text';
        summaryText.textContent = summaryResult;
        summaryEl.appendChild(summaryText);

        dom.convSummary.appendChild(summaryEl);
        hasContent = true;
      }
    }

    // Categories
    if (conv.analysis && conv.analysis.categories && dom.convCategories) {
      var cats = conv.analysis.categories;
      var catResult = cats.result;
      if (catResult) {
        var catContainer = document.createElement('div');
        catContainer.className = 'ai-categories';

        var catLabel = document.createElement('div');
        catLabel.className = 'ai-info-label';
        catLabel.textContent = 'Categories';
        catContainer.appendChild(catLabel);

        var catTags = document.createElement('div');
        catTags.className = 'ai-info-tags';

        var tagList = Array.isArray(catResult) ? catResult : (typeof catResult === 'string' ? catResult.split(',') : []);
        for (var c = 0; c < tagList.length; c++) {
          var tagStr = (tagList[c] + '').trim();
          if (!tagStr) continue;
          var tagEl = document.createElement('span');
          tagEl.className = 'category-tag';
          tagEl.textContent = tagStr;
          catTags.appendChild(tagEl);
        }

        if (catTags.childElementCount > 0) {
          catContainer.appendChild(catTags);
          dom.convCategories.appendChild(catContainer);
          hasContent = true;
        }
      }
    }

    // Duplicates
    if (conv.duplicates && conv.duplicates.length > 0 && dom.convDuplicates) {
      var dupContainer = document.createElement('div');
      dupContainer.className = 'ai-duplicates';

      var dupLabel = document.createElement('div');
      dupLabel.className = 'ai-info-label ai-info-warning';
      dupLabel.textContent = 'Possible Duplicates (' + conv.duplicates.length + ')';
      dupContainer.appendChild(dupLabel);

      var dupList = document.createElement('ul');
      dupList.className = 'duplicate-list';

      for (var d = 0; d < conv.duplicates.length; d++) {
        var dup = conv.duplicates[d];
        var li = document.createElement('li');
        li.className = 'duplicate-item';

        var dupLink = document.createElement('a');
        dupLink.href = '#';
        dupLink.textContent = truncate(dup.title || 'Untitled', 50);
        dupLink.title = dup.match_type + ' (' + (dup.similarity_score * 100).toFixed(0) + '% match)';
        dupLink.addEventListener('click', (function (dupId) {
          return function (e) {
            e.preventDefault();
            loadConversation(dupId);
          };
        })(dup.id));
        li.appendChild(dupLink);

        var scoreSpan = document.createElement('span');
        scoreSpan.className = 'dup-score';
        scoreSpan.textContent = (dup.similarity_score * 100).toFixed(0) + '%';
        li.appendChild(scoreSpan);

        dupList.appendChild(li);
      }

      dupContainer.appendChild(dupList);
      dom.convDuplicates.appendChild(dupContainer);
      hasContent = true;
    }

    // Show/hide AI info container
    if (dom.convAiInfo && hasContent) {
      dom.convAiInfo.classList.remove('hidden');
    }
  }

  // --- Message Rendering (chunked to prevent UI lockup) ---------------------

  var _renderAbortController = null;

  function renderMessages(messages) {
    // Abort any in-progress chunked render
    if (_renderAbortController) {
      _renderAbortController.abort = true;
    }

    dom.messagesContainer.innerHTML = '';

    if (!messages || messages.length === 0) {
      dom.messagesContainer.innerHTML = '<div class="no-messages">No messages in this conversation</div>';
      return;
    }

    var CHUNK_SIZE = 25;

    // Small conversations: render synchronously (no perceptible delay)
    if (messages.length <= CHUNK_SIZE) {
      var fragment = document.createDocumentFragment();
      for (var i = 0; i < messages.length; i++) {
        fragment.appendChild(renderMessage(messages[i]));
      }
      dom.messagesContainer.appendChild(fragment);
      return;
    }

    // Large conversations: render in chunks, yielding to event loop between batches
    var controller = { abort: false };
    _renderAbortController = controller;
    var idx = 0;

    function renderChunk() {
      if (controller.abort) return;

      var fragment = document.createDocumentFragment();
      var end = Math.min(idx + CHUNK_SIZE, messages.length);

      for (var i = idx; i < end; i++) {
        fragment.appendChild(renderMessage(messages[i]));
      }

      dom.messagesContainer.appendChild(fragment);
      idx = end;

      if (idx < messages.length) {
        requestAnimationFrame(renderChunk);
      } else {
        // Rendering complete, clear controller
        if (_renderAbortController === controller) {
          _renderAbortController = null;
        }
      }
    }

    // Kick off first chunk immediately
    renderChunk();
  }

  function renderMessage(message) {
    var el = document.createElement('div');
    el.className = 'message message-' + (message.sender || 'unknown');

    // Sender label
    var senderEl = document.createElement('div');
    senderEl.className = 'message-sender ' + (message.sender || 'unknown');
    var senderName = message.sender === 'human' ? 'Human'
      : message.sender === 'assistant' ? 'Assistant'
      : message.sender === 'system' ? 'System'
      : message.sender || 'Unknown';
    senderEl.textContent = senderName;

    // Timestamp next to sender
    if (message.timestamp) {
      var timeEl = document.createElement('span');
      timeEl.className = 'message-time';
      timeEl.textContent = formatTime(message.timestamp);
      senderEl.appendChild(timeEl);
    }

    el.appendChild(senderEl);

    // Thinking section (collapsible)
    if (message.thinkingSteps && message.thinkingSteps.length > 0) {
      var details = document.createElement('details');
      details.className = 'thinking-block';

      var summary = document.createElement('summary');
      var thinkingLabel = 'Thinking';
      var duration = formatDuration(message.thinkingStartTime, message.thinkingEndTime);
      if (duration) {
        thinkingLabel += ' (' + duration + ')';
      }
      summary.textContent = thinkingLabel;
      details.appendChild(summary);

      var thinkingContent = document.createElement('div');
      thinkingContent.className = 'thinking-content';

      for (var s = 0; s < message.thinkingSteps.length; s++) {
        var step = message.thinkingSteps[s];
        var stepEl = document.createElement('div');
        stepEl.className = 'thinking-step';

        if (step.isHeader) {
          stepEl.className += ' thinking-header';
          stepEl.innerHTML = '<strong>' + escapeHtml(step.text) + '</strong>';
        } else if (step.isSummary) {
          stepEl.className += ' thinking-summary';
          stepEl.textContent = step.text;
        } else {
          stepEl.textContent = step.text;
        }

        thinkingContent.appendChild(stepEl);
      }

      details.appendChild(thinkingContent);
      el.appendChild(details);
    }

    // Message body
    var bodyEl = document.createElement('div');
    bodyEl.className = 'message-body';

    if (message.text) {
      try {
        // Cap rendering at 200KB to prevent UI lockup on massive messages
        var MAX_RENDER_LEN = 200000;
        var textToRender = message.text;
        var wasTruncated = false;
        if (textToRender.length > MAX_RENDER_LEN) {
          textToRender = textToRender.slice(0, MAX_RENDER_LEN);
          wasTruncated = true;
        }
        bodyEl.innerHTML = renderMarkdown(textToRender);
        if (wasTruncated) {
          var truncNote = document.createElement('div');
          truncNote.className = 'message-metadata';
          truncNote.textContent = '[Message truncated — ' + (message.text.length / 1024).toFixed(0) + 'KB total, showing first ' + (MAX_RENDER_LEN / 1024).toFixed(0) + 'KB]';
          bodyEl.appendChild(truncNote);
        }
      } catch (_) {
        bodyEl.textContent = message.text.length > 200000 ? message.text.slice(0, 200000) + '\n[Truncated]' : message.text;
      }

      // Strip any script tags that might have gotten through
      var scripts = bodyEl.querySelectorAll('script');
      for (var sc = 0; sc < scripts.length; sc++) {
        scripts[sc].remove();
      }

      // Make links open externally
      var links = bodyEl.querySelectorAll('a');
      for (var ln = 0; ln < links.length; ln++) {
        links[ln].setAttribute('target', '_blank');
        links[ln].setAttribute('rel', 'noopener noreferrer');
      }
    }

    el.appendChild(bodyEl);

    // Metadata line
    if (message.model || message.effort || message.mode) {
      var metaEl = document.createElement('div');
      metaEl.className = 'message-metadata';

      var parts = [];
      if (message.model) parts.push(message.model);
      if (message.effort) parts.push('effort: ' + message.effort);
      if (message.mode) parts.push(message.mode);

      metaEl.textContent = parts.join(' \u00b7 ');
      el.appendChild(metaEl);
    }

    return el;
  }

  // --- Historian: Citation Link Rendering ------------------------------------

  function renderHistorianCitations(text) {
    // Replace [ID: uuid] patterns with clickable links
    return text.replace(/\[ID:\s*([a-zA-Z0-9_\-]+)\]/g, function (_match, uuid) {
      return '<a href="#" class="historian-citation-link" data-conv-id="' + escapeHtml(uuid) + '">[' + escapeHtml(uuid.slice(0, 8)) + '...]</a>';
    });
  }

  // --- Historian: Message Rendering ------------------------------------------

  function renderHistorianMessage(role, content, toolsUsed, isThinking) {
    if (!dom.historianMessages) return;

    if (isThinking) {
      // Remove any existing thinking indicator first
      var existing = dom.historianMessages.querySelector('.historian-thinking');
      if (existing) existing.remove();

      var thinkEl = document.createElement('div');
      thinkEl.className = 'historian-thinking';
      thinkEl.innerHTML = '<span class="historian-thinking-dot"></span><span class="historian-thinking-text">Thinking...</span>';
      dom.historianMessages.appendChild(thinkEl);
      dom.historianMessages.scrollTop = dom.historianMessages.scrollHeight;
      return;
    }

    // Remove thinking indicator if present
    var thinkingEl = dom.historianMessages.querySelector('.historian-thinking');
    if (thinkingEl) thinkingEl.remove();

    // Remove tool indicator if present
    var toolEl = dom.historianMessages.querySelector('.historian-tool-indicator');
    if (toolEl) toolEl.remove();

    var msgEl = document.createElement('div');
    msgEl.className = 'historian-msg historian-msg-' + (role === 'user' ? 'user' : 'assistant');

    if (role === 'user') {
      msgEl.textContent = content;
    } else {
      // Render markdown and citations for assistant messages
      var withCitations = renderHistorianCitations(content);
      // We need to render markdown on the raw text then inject citation links
      // Process: markdown render first, then replace citation placeholders
      var mdHtml = renderMarkdown(content);
      // Apply citation replacement to the rendered HTML
      mdHtml = mdHtml.replace(/\[ID:\s*([a-zA-Z0-9_\-]+)\]/g, function (_match, uuid) {
        return '<a href="#" class="historian-citation-link" data-conv-id="' + escapeHtml(uuid) + '">[' + escapeHtml(uuid.slice(0, 8)) + '...]</a>';
      });

      var bodyEl = document.createElement('div');
      bodyEl.className = 'historian-msg-body';
      bodyEl.innerHTML = mdHtml;

      // Wire up citation links
      var links = bodyEl.querySelectorAll('.historian-citation-link');
      for (var i = 0; i < links.length; i++) {
        links[i].addEventListener('click', (function (convId) {
          return function (e) {
            e.preventDefault();
            loadConversation(convId);
          };
        })(links[i].dataset.convId));
      }

      msgEl.appendChild(bodyEl);

      // Show tools used if any
      if (toolsUsed && toolsUsed.length > 0) {
        var toolsEl = document.createElement('div');
        toolsEl.className = 'historian-msg-tools';
        toolsEl.textContent = 'Used: ' + toolsUsed.join(', ');
        msgEl.appendChild(toolsEl);
      }
    }

    dom.historianMessages.appendChild(msgEl);
    dom.historianMessages.scrollTop = dom.historianMessages.scrollHeight;
  }

  function showHistorianToolCall(toolName) {
    if (!dom.historianMessages) return;

    // Update or create tool indicator
    var existing = dom.historianMessages.querySelector('.historian-tool-indicator');
    if (existing) {
      existing.querySelector('.historian-tool-name').textContent = toolName + '...';
    } else {
      var toolEl = document.createElement('div');
      toolEl.className = 'historian-tool-indicator';
      toolEl.innerHTML = '<span class="historian-thinking-dot"></span><span class="historian-tool-name">' + escapeHtml(toolName) + '...</span>';
      dom.historianMessages.appendChild(toolEl);
    }
    dom.historianMessages.scrollTop = dom.historianMessages.scrollHeight;
  }

  // --- Historian: Send Query -------------------------------------------------

  async function sendHistorianQuery(query) {
    if (!query || !query.trim()) return;
    if (state.historianLoading) return;
    if (!window.electronAPI || !window.electronAPI.historianQuery) {
      showToast('Historian not available', 'error');
      return;
    }

    state.historianLoading = true;

    // Switch to chat view if not already there
    if (state.switchView) state.switchView('chat');

    // Render user message
    renderHistorianMessage('user', query);
    state.historianMessages.push({ role: 'user', content: query });

    // Clear input
    if (dom.historianInput) dom.historianInput.value = '';

    // Show thinking indicator
    renderHistorianMessage('assistant', '', [], true);

    try {
      var result = await window.electronAPI.historianQuery(query);

      if (result && result.error) {
        renderHistorianMessage('assistant', 'Error: ' + result.error, []);
        state.historianMessages.push({ role: 'assistant', content: 'Error: ' + result.error });
        state.historianLoading = false;
        return;
      }
      var content = (result && result.content) ? result.content : 'No response received.';
      var toolsUsed = (result && result.toolsUsed) ? result.toolsUsed : [];

      renderHistorianMessage('assistant', content, toolsUsed);
      state.historianMessages.push({ role: 'assistant', content: content });
      if (state.loadChatSessionsList) state.loadChatSessionsList();
    } catch (err) {
      // Remove thinking indicator on error
      var thinkEl = dom.historianMessages.querySelector('.historian-thinking');
      if (thinkEl) thinkEl.remove();
      var toolEl2 = dom.historianMessages.querySelector('.historian-tool-indicator');
      if (toolEl2) toolEl2.remove();

      renderHistorianMessage('assistant', 'Error: ' + (err.message || 'Query failed. Please try again.'), []);
    } finally {
      state.historianLoading = false;
    }
  }

  // --- Historian: Dashboard Data ---------------------------------------------

  async function loadHistorianDashboard() {
    if (!window.electronAPI) return;

    // Load embed status
    if (window.electronAPI.historianEmbedStatus) {
      try {
        var embedStatus = await window.electronAPI.historianEmbedStatus();
        updateEmbedStatusDisplay(embedStatus);
      } catch (_) {
        // Non-fatal — historian may not be fully set up yet
      }
    }

    // Load insight counts
    if (window.electronAPI.historianInsightCounts) {
      try {
        var counts = await window.electronAPI.historianInsightCounts();
        renderInsightCountsPanel(counts);
      } catch (_) {}
    }

    // Load open threads
    if (window.electronAPI.historianGetThreads) {
      try {
        var threads = await window.electronAPI.historianGetThreads({ status: 'open', limit: 5 });
        renderThreadPanel(threads);
      } catch (_) {}
    }

    // Load insight cards
    if (window.electronAPI.historianGetInsights) {
      try {
        var insights = await window.electronAPI.historianGetInsights({ limit: 20 });
        renderInsightCards(insights);
      } catch (_) {}
    }
  }

  function updateEmbedStatusDisplay(status) {
    if (!status) return;
    var embedded = status.embeddedConversations || 0;
    var total = status.totalConversations || 0;
    var pct = total > 0 ? Math.round((embedded / total) * 100) : 0;

    if (dom.historianEmbedCount) dom.historianEmbedCount.textContent = embedded.toLocaleString();
    if (dom.historianEmbedTotal) dom.historianEmbedTotal.textContent = total.toLocaleString();
    if (dom.historianEmbedBar) dom.historianEmbedBar.style.width = pct + '%';

    if (dom.historianEmbedProgressText) {
      if (status.processing) {
        dom.historianEmbedProgressText.textContent = 'Processing...';
      } else if (total === 0) {
        dom.historianEmbedProgressText.textContent = 'No conversations to embed';
      } else if (embedded === total) {
        dom.historianEmbedProgressText.textContent = 'All conversations embedded';
      } else {
        dom.historianEmbedProgressText.textContent = pct + '% complete';
      }
    }
  }

  function renderInsightCountsPanel(counts) {
    if (!dom.historianInsightCounts || !counts) return;

    var typeLabels = {
      open_thread: 'Open Threads',
      topic_cluster: 'Topic Clusters',
      recurring_question: 'Recurring Questions',
      cross_provider: 'Cross-Provider',
      evolution: 'Evolution',
      abandoned: 'Abandoned'
    };

    var typeColors = {
      open_thread: 'amber',
      topic_cluster: 'teal',
      recurring_question: 'purple',
      cross_provider: 'green',
      evolution: 'blue',
      abandoned: 'gray'
    };

    dom.historianInsightCounts.innerHTML = '';
    var keys = Object.keys(counts);
    if (keys.length === 0) {
      dom.historianInsightCounts.innerHTML = '<div class="historian-insight-empty">No insights yet. Run a scan.</div>';
      return;
    }

    for (var i = 0; i < keys.length; i++) {
      var type = keys[i];
      var count = counts[type] || 0;
      if (count === 0) continue;

      var row = document.createElement('div');
      row.className = 'historian-insight-count-row';

      var dot = document.createElement('span');
      dot.className = 'historian-insight-dot insight-color-' + (typeColors[type] || 'gray');
      row.appendChild(dot);

      var label = document.createElement('span');
      label.className = 'historian-insight-count-label';
      label.textContent = typeLabels[type] || type;
      row.appendChild(label);

      var num = document.createElement('span');
      num.className = 'historian-insight-count-num';
      num.textContent = count;
      row.appendChild(num);

      dom.historianInsightCounts.appendChild(row);
    }
  }

  function renderThreadPanel(threads) {
    if (!dom.historianThreadList) return;

    dom.historianThreadList.innerHTML = '';

    var count = Array.isArray(threads) ? threads.length : 0;
    if (dom.historianThreadCountBadge) {
      dom.historianThreadCountBadge.textContent = count;
    }

    if (count === 0) {
      dom.historianThreadList.innerHTML = '<div class="historian-thread-empty">No open threads</div>';
      return;
    }

    for (var i = 0; i < threads.length; i++) {
      var thread = threads[i];
      var item = document.createElement('div');
      item.className = 'historian-thread-item';

      var statusBadge = document.createElement('span');
      statusBadge.className = 'historian-thread-status-badge thread-status-' + (thread.status || 'open');
      statusBadge.textContent = thread.status || 'open';
      item.appendChild(statusBadge);

      var title = document.createElement('span');
      title.className = 'historian-thread-title';
      title.textContent = truncate(thread.title || 'Untitled Thread', 50);
      title.title = thread.title || '';
      item.appendChild(title);

      dom.historianThreadList.appendChild(item);
    }
  }

  // --- Historian: Insight Cards ----------------------------------------------

  var INSIGHT_TYPE_META = {
    open_thread:        { label: 'Open Thread',         color: 'amber'  },
    topic_cluster:      { label: 'Topic Cluster',        color: 'teal'   },
    recurring_question: { label: 'Recurring Question',   color: 'purple' },
    cross_provider:     { label: 'Cross-Provider',       color: 'green'  },
    evolution:          { label: 'Evolution',            color: 'blue'   },
    abandoned:          { label: 'Abandoned',            color: 'gray'   }
  };

  function renderInsightCards(insights) {
    if (!dom.historianCardsGrid) return;

    dom.historianCardsGrid.innerHTML = '';

    if (!Array.isArray(insights) || insights.length === 0) {
      dom.historianCardsGrid.innerHTML = '<div class="historian-cards-empty">No insights yet. Run a full scan from the dashboard.</div>';
      return;
    }

    var fragment = document.createDocumentFragment();

    for (var i = 0; i < insights.length; i++) {
      var insight = insights[i];
      var meta = INSIGHT_TYPE_META[insight.type] || { label: insight.type || 'Insight', color: 'gray' };

      var card = document.createElement('div');
      card.className = 'insight-card';
      card.dataset.insightId = insight.id;

      // Header row: type badge + dismiss button
      var cardHeader = document.createElement('div');
      cardHeader.className = 'insight-card-header';

      var badge = document.createElement('span');
      badge.className = 'insight-type-badge insight-type-' + meta.color;
      badge.textContent = meta.label;
      cardHeader.appendChild(badge);

      var dismissBtn = document.createElement('button');
      dismissBtn.className = 'insight-dismiss-btn';
      dismissBtn.title = 'Dismiss insight';
      dismissBtn.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="none"><path d="M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12L19 6.41Z" fill="currentColor"/></svg>';
      dismissBtn.addEventListener('click', (function (insightId, cardEl) {
        return function (e) {
          e.stopPropagation();
          dismissInsight(insightId, cardEl);
        };
      })(insight.id, card));
      cardHeader.appendChild(dismissBtn);

      card.appendChild(cardHeader);

      // Title
      if (insight.title) {
        var titleEl = document.createElement('div');
        titleEl.className = 'insight-card-title';
        titleEl.textContent = insight.title;
        card.appendChild(titleEl);
      }

      // Body preview
      if (insight.body) {
        var bodyEl = document.createElement('div');
        bodyEl.className = 'insight-card-body';
        bodyEl.textContent = truncate(insight.body, 180);
        card.appendChild(bodyEl);
      }

      // Confidence bar
      if (typeof insight.confidence === 'number') {
        var confWrap = document.createElement('div');
        confWrap.className = 'insight-confidence-wrap';

        var confLabel = document.createElement('span');
        confLabel.className = 'insight-confidence-label';
        confLabel.textContent = 'Confidence';
        confWrap.appendChild(confLabel);

        var confBarOuter = document.createElement('div');
        confBarOuter.className = 'insight-confidence-bar-outer';

        var confBarInner = document.createElement('div');
        confBarInner.className = 'insight-confidence-bar-inner';
        confBarInner.style.width = Math.round(insight.confidence * 100) + '%';
        confBarOuter.appendChild(confBarInner);
        confWrap.appendChild(confBarOuter);

        var confPct = document.createElement('span');
        confPct.className = 'insight-confidence-pct';
        confPct.textContent = Math.round(insight.confidence * 100) + '%';
        confWrap.appendChild(confPct);

        card.appendChild(confWrap);
      }

      // Linked conversations count
      var convIds = insight.conversation_ids || insight.conversationIds || [];
      if (Array.isArray(convIds) && convIds.length > 0) {
        var linkedEl = document.createElement('div');
        linkedEl.className = 'insight-linked-count';
        linkedEl.textContent = convIds.length + ' conversation' + (convIds.length !== 1 ? 's' : '');
        card.appendChild(linkedEl);
      }

      fragment.appendChild(card);
    }

    dom.historianCardsGrid.appendChild(fragment);
  }

  async function dismissInsight(insightId, cardEl) {
    if (!window.electronAPI || !window.electronAPI.historianDismissInsight) return;
    try {
      await window.electronAPI.historianDismissInsight(insightId);
      // Animate out
      cardEl.style.opacity = '0';
      cardEl.style.transform = 'scale(0.95)';
      cardEl.style.transition = 'opacity 0.2s ease, transform 0.2s ease';
      setTimeout(function () {
        if (cardEl.parentNode) cardEl.parentNode.removeChild(cardEl);
        // Show empty state if no cards remain
        if (dom.historianCardsGrid && dom.historianCardsGrid.children.length === 0) {
          dom.historianCardsGrid.innerHTML = '<div class="historian-cards-empty">No insights yet. Run a full scan from the dashboard.</div>';
        }
      }, 200);
    } catch (err) {
      showToast('Failed to dismiss insight', 'error');
    }
  }

  // --- Historian: Session Restore --------------------------------------------

  async function restoreHistorianSession() {
    if (!window.electronAPI || !window.electronAPI.historianGetSession) return;
    try {
      var session = await window.electronAPI.historianGetSession();
      if (!Array.isArray(session) || session.length === 0) return;
      state.historianMessages = session;
      if (dom.historianView && session.length > 0) dom.historianView.classList.add('chat-active');
      for (var i = 0; i < session.length; i++) {
        var msg = session[i];
        if (msg.role === 'user' || msg.role === 'assistant') {
          renderHistorianMessage(msg.role, msg.content || '');
        }
      }
    } catch (_) {
      // Session restore is best-effort
    }
  }

  // --- Navigation ------------------------------------------------------------

  function showListView() {
    state.currentConversation = null;
    dom.conversationView.classList.add('hidden');
    if (dom.analyticsView) dom.analyticsView.classList.add('hidden');

    if (state.conversations.length > 0) {
      dom.emptyState.classList.add('hidden');
      if (dom.historianView) dom.historianView.classList.remove('hidden');
    } else {
      dom.emptyState.classList.remove('hidden');
      if (dom.historianView) dom.historianView.classList.add('hidden');
    }

    // Deselect active item
    var items = dom.conversationList.querySelectorAll('.conversation-item.active');
    for (var i = 0; i < items.length; i++) {
      items[i].classList.remove('active');
    }
  }

  // --- Settings Modal --------------------------------------------------------

  function populateModelDropdown(providers, selectedProvider, selectedModel) {
    var modelSelect = document.getElementById('ai-model-select');
    if (!modelSelect || !providers || !providers[selectedProvider]) return;

    modelSelect.innerHTML = '';
    var models = providers[selectedProvider].models;
    for (var i = 0; i < models.length; i++) {
      var opt = document.createElement('option');
      opt.value = models[i].id;
      opt.textContent = models[i].label;
      if (models[i].id === selectedModel) opt.selected = true;
      modelSelect.appendChild(opt);
    }
  }

  async function renderSettingsModal() {
    if (!dom.settingsModal) return;

    dom.settingsModal.classList.remove('hidden');
    state.settingsOpen = true;
    loadSettingsExtensions();

    // Load AI config (provider, model, registry)
    if (window.electronAPI && window.electronAPI.aiGetConfig) {
      try {
        var config = await window.electronAPI.aiGetConfig();
        if (!config) return;

        var providerSelect = document.getElementById('ai-provider-select');
        var authSourceEl = document.getElementById('provider-auth-source');

        if (providerSelect) {
          providerSelect.value = config.provider;
        }

        populateModelDropdown(config.providers, config.provider, config.model);

        // Show auth source
        if (window.electronAPI.aiGetStatus) {
          var status = await window.electronAPI.aiGetStatus();
          var currentStatus = status[config.provider];
          if (authSourceEl && currentStatus) {
            if (currentStatus.configured) {
              authSourceEl.textContent = currentStatus.authSource || 'Configured';
              authSourceEl.className = 'provider-status status-ok';
            } else {
              authSourceEl.textContent = 'Not configured';
              authSourceEl.className = 'provider-status status-error';
            }
          }
        }
      } catch (err) {
        console.error('Failed to load AI config:', err);
      }
    }

    // Load API keys into inputs (masked)
    if (window.electronAPI && window.electronAPI.apiKeysGet) {
      try {
        var keys = await window.electronAPI.apiKeysGet();
        var zaiInput = document.getElementById('apikey-zai');
        var minimaxInput = document.getElementById('apikey-minimax');
        // Keys are never sent to the renderer; show a masked hint instead.
        if (zaiInput) { zaiInput.value = ''; zaiInput.placeholder = keys.zaiConfigured ? 'Set (' + keys.zai + '), type to replace' : 'Not set'; }
        if (minimaxInput) { minimaxInput.value = ''; minimaxInput.placeholder = keys.minimaxConfigured ? 'Set (' + keys.minimax + '), type to replace' : 'Not set'; }
      } catch (err) {
        console.error('Failed to load API keys:', err);
      }
    }
  }

  function hideSettingsModal() {
    if (dom.settingsModal) {
      dom.settingsModal.classList.add('hidden');
    }
    state.settingsOpen = false;
  }

  // --- Drag & Drop -----------------------------------------------------------

  var dragCounter = 0;

  function setupDragAndDrop() {
    dom.app.addEventListener('dragenter', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragCounter++;
      dom.dropOverlay.classList.remove('hidden');
    });

    dom.app.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.stopPropagation();
    });

    dom.app.addEventListener('dragleave', function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragCounter--;
      if (dragCounter <= 0) {
        dragCounter = 0;
        dom.dropOverlay.classList.add('hidden');
      }
    });

    dom.app.addEventListener('drop', async function (e) {
      e.preventDefault();
      e.stopPropagation();
      dragCounter = 0;
      dom.dropOverlay.classList.add('hidden');

      var files = e.dataTransfer && e.dataTransfer.files;
      if (!files || files.length === 0) return;

      // Collect file paths from the drop event
      var paths = [];
      for (var i = 0; i < files.length; i++) {
        var p = null;
        // Electron 35+: use webUtils.getPathForFile via preload
        if (window.electronAPI && window.electronAPI.getPathForFile) {
          try { p = window.electronAPI.getPathForFile(files[i]); } catch (_) {}
        }
        // Fallback for older Electron
        if (!p && files[i].path) {
          p = files[i].path;
        }
        if (p) paths.push(p);
      }

      if (paths.length === 0) return;

      showImportOverlay('Scanning and importing...');

      // Preferred: send paths to main process for full import pipeline
      if (window.electronAPI && window.electronAPI.importDroppedPaths) {
        try {
          await window.electronAPI.importDroppedPaths(paths);
          // The files-imported event will fire when done, which calls handleFilesImported
        } catch (err) {
          console.error('Dropped file import failed:', err);
          hideImportOverlay();
          showToast('Import failed: ' + (err.message || 'Unknown error'), 'error');
        }
      } else {
        // Fallback: read each file individually through getFileContent
        // and then let the main process know (limited - no DB insert)
        await processDroppedFilesLegacy(paths);
      }
    });
  }

  async function processDroppedFilesLegacy(paths) {
    var inserted = 0;
    var errors = 0;

    for (var i = 0; i < paths.length; i++) {
      var filePath = paths[i];
      updateImportProgress(i + 1, paths.length, filePath.split(/[/\\]/).pop());

      try {
        await window.electronAPI.getFileContent(filePath);
        inserted++;
      } catch (err) {
        console.error('Failed to read dropped file:', filePath, err);
        errors++;
      }
    }

    hideImportOverlay();

    // Attempt to refresh from DB in case getFileContent triggered inserts
    try {
      await refreshList();
      await updateStatsBar();
      await updateSourceFilterDropdown();
    } catch (_) {
      // Best effort
    }

    if (inserted > 0 || errors > 0) {
      var msg = inserted + ' file' + (inserted !== 1 ? 's' : '') + ' processed';
      if (errors > 0) msg += ', ' + errors + ' error' + (errors !== 1 ? 's' : '');
      showToast(msg, errors > 0 ? 'error' : 'success');
    }
  }

  // --- Import Report Modal ----------------------------------------------------

  function showImportReport(report) {
    // Remove existing report modal if present
    var existing = document.getElementById('import-report-modal');
    if (existing) existing.remove();

    var overlay = document.createElement('div');
    overlay.id = 'import-report-modal';
    overlay.className = 'overlay';
    overlay.style.zIndex = '9999';

    var panel = document.createElement('div');
    panel.className = 'settings-panel';
    panel.style.maxWidth = '600px';
    panel.style.maxHeight = '80vh';
    panel.style.display = 'flex';
    panel.style.flexDirection = 'column';

    // Header
    var header = document.createElement('div');
    header.className = 'settings-header';
    header.innerHTML = '<h2>Import Report</h2>';
    var closeBtn = document.createElement('button');
    closeBtn.className = 'icon-btn';
    closeBtn.title = 'Close';
    closeBtn.innerHTML = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none"><path d="M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12L19 6.41Z" fill="currentColor"/></svg>';
    closeBtn.onclick = function () { overlay.remove(); };
    header.appendChild(closeBtn);
    panel.appendChild(header);

    // Stats summary
    var stats = document.createElement('div');
    stats.className = 'settings-body';
    stats.style.overflowY = 'auto';

    var summaryHtml = '<section class="settings-section"><h3>Summary</h3><div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:13px;">';
    summaryHtml += '<div><span style="color:var(--nn-text-secondary)">Total files:</span> ' + report.total + '</div>';
    summaryHtml += '<div><span style="color:var(--nn-accent-green,#4caf50)">Imported:</span> ' + report.inserted + '</div>';
    summaryHtml += '<div><span style="color:var(--nn-text-secondary)">Duplicates:</span> ' + report.duplicates + '</div>';
    summaryHtml += '<div><span style="color:var(--nn-accent-red,#f44336)">Errors:</span> ' + report.errors + '</div>';
    summaryHtml += '</div></section>';

    // Error details
    if (report.errorDetails.length > 0) {
      summaryHtml += '<section class="settings-section"><h3>Errors (' + report.errorDetails.length + ')</h3>';
      var showMax = Math.min(report.errorDetails.length, 50);
      summaryHtml += '<div style="max-height:300px;overflow-y:auto;font-size:11px;font-family:monospace;background:var(--nn-bg-elevated);border-radius:6px;padding:8px;">';
      for (var i = 0; i < showMax; i++) {
        var detail = report.errorDetails[i];
        if (typeof detail === 'string') {
          summaryHtml += '<div style="padding:2px 0;border-bottom:1px solid var(--nn-border);color:var(--nn-text-secondary)">' + detail.replace(/</g, '&lt;') + '</div>';
        }
      }
      if (report.errorDetails.length > showMax) {
        summaryHtml += '<div style="padding:6px 0;color:var(--nn-text-tertiary);font-style:italic">... and ' + (report.errorDetails.length - showMax) + ' more</div>';
      }
      summaryHtml += '</div></section>';
    }

    stats.innerHTML = summaryHtml;
    panel.appendChild(stats);
    overlay.appendChild(panel);
    document.body.appendChild(overlay);

    // Close on overlay click
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) overlay.remove();
    });
  }

  // --- About Modal -----------------------------------------------------------

  function openAboutModal() {
    if (dom.aboutOverlay) {
      dom.aboutOverlay.classList.remove('hidden');
    }
    // Load version info
    if (dom.aboutVersions && window.electronAPI && window.electronAPI.getVersions) {
      window.electronAPI.getVersions().then(function (v) {
        if (v) dom.aboutVersions.textContent = 'Electron ' + v.electron + ' / Node ' + v.node;
      });
    }
  }

  function closeAboutModal() {
    if (dom.aboutOverlay) {
      dom.aboutOverlay.classList.add('hidden');
    }
  }

  // --- Status Bar Update -----------------------------------------------------

  function updateStatusBarConversationCount(count) {
    if (!dom.statusBarText) return;
    if (typeof count === 'number' && count > 0) {
      dom.statusBarText.textContent = 'Status: Ready | ' + count.toLocaleString() + ' conversation' + (count !== 1 ? 's' : '');
    } else {
      dom.statusBarText.textContent = 'Status: Ready';
    }
  }

  // --- Event Listener Setup --------------------------------------------------

  function setupEventListeners() {
    // Import buttons
    if (dom.importBtn) {
      dom.importBtn.addEventListener('click', function () {
        if (window.electronAPI) {
          window.electronAPI.importFiles();
        }
      });
    }

    if (dom.emptyImportBtn) {
      dom.emptyImportBtn.addEventListener('click', function () {
        if (window.electronAPI) {
          window.electronAPI.importFiles();
        }
      });
    }

    // Directory import suggestion button
    if (dom.emptyImportDirBtn) {
      dom.emptyImportDirBtn.addEventListener('click', function () {
        if (window.electronAPI) {
          window.electronAPI.importDirectory();
        }
      });
    }

    // Nav import button (sidebar) - toggles import panel
    if (dom.navImportBtn) {
      dom.navImportBtn.addEventListener('click', function () {
        var panel = document.getElementById('import-panel');
        if (panel) {
          panel.classList.toggle('hidden');
          dom.navImportBtn.classList.toggle('active', !panel.classList.contains('hidden'));
        }
      });
    }

    // Import panel buttons
    var importFilesBtn = document.getElementById('import-files-btn');
    var importDirBtn = document.getElementById('import-dir-btn');
    if (importFilesBtn) {
      importFilesBtn.addEventListener('click', function () {
        if (window.electronAPI) window.electronAPI.importFiles();
        var panel = document.getElementById('import-panel');
        if (panel) panel.classList.add('hidden');
      });
    }
    if (importDirBtn) {
      importDirBtn.addEventListener('click', function () {
        if (window.electronAPI) window.electronAPI.importDirectory();
        var panel = document.getElementById('import-panel');
        if (panel) panel.classList.add('hidden');
      });
    }

    // Sidebar toggle
    if (dom.sidebarToggle) {
      dom.sidebarToggle.addEventListener('click', function () {
        if (dom.sidebar) {
          dom.sidebar.classList.toggle('cl-sidebar-collapsed');
        }
      });
    }

    // About button
    if (dom.aboutBtn) {
      dom.aboutBtn.addEventListener('click', function () {
        openAboutModal();
      });
    }

    // About close
    if (dom.aboutClose) {
      dom.aboutClose.addEventListener('click', function () {
        closeAboutModal();
      });
    }

    // About overlay click-outside to close
    if (dom.aboutOverlay) {
      dom.aboutOverlay.addEventListener('click', function (e) {
        if (e.target === dom.aboutOverlay) {
          closeAboutModal();
        }
      });
    }

    // Window controls
    if (dom.winMinimize && window.electronAPI && window.electronAPI.windowMinimize) {
      dom.winMinimize.addEventListener('click', function () {
        window.electronAPI.windowMinimize();
      });
    }
    if (dom.winMaximize && window.electronAPI && window.electronAPI.windowMaximize) {
      dom.winMaximize.addEventListener('click', function () {
        window.electronAPI.windowMaximize();
      });
    }
    if (dom.winClose && window.electronAPI && window.electronAPI.windowClose) {
      dom.winClose.addEventListener('click', function () {
        window.electronAPI.windowClose();
      });
    }

    // Search
    if (dom.searchInput) {
      dom.searchInput.addEventListener('input', function () {
        debouncedSearch(dom.searchInput.value);
      });
    }

    // Sort
    if (dom.sortSelect) {
      dom.sortSelect.addEventListener('change', function () {
        state.sortOrder = dom.sortSelect.value;
        refreshList();
      });
    }

    // Refresh Analysis button (sidebar footer)
    var refreshBtn = document.getElementById('refresh-analysis-btn');
    if (refreshBtn) {
      refreshBtn.addEventListener('click', function () {
        if (!window.electronAPI || !window.electronAPI.analyticsReprocessAll) return;
        refreshBtn.classList.add('processing');
        refreshBtn.disabled = true;
        showToast('Refreshing analysis...', 'info');
        window.electronAPI.analyticsReprocessAll().then(function (result) {
          refreshBtn.classList.remove('processing');
          refreshBtn.disabled = false;
          if (result && result.ok) {
            showToast('Analysis refreshed', 'success');
          } else {
            showToast('Analysis failed: ' + (result && result.error || 'Unknown'), 'error');
          }
        });
      });
    }

    // ───────── Duplicate Detection (dashboard) ─────────
    (function bindDupUI() {
      var scanBtn = document.getElementById('dup-scan-btn');
      var reviewBtn = document.getElementById('dup-review-btn');
      var thresholdInput = document.getElementById('dup-threshold');
      var pairCountEl = document.getElementById('dup-pair-count');
      var pairSEl = document.getElementById('dup-pair-s');
      var barWrap = document.getElementById('dup-bar-wrap');
      var bar = document.getElementById('dup-bar');
      var progressText = document.getElementById('dup-progress-text');
      var modal = document.getElementById('dup-review-modal');
      var modalClose = document.getElementById('dup-review-close');
      var listEl = document.getElementById('dup-review-list');
      var emptyEl = document.getElementById('dup-review-empty');
      var summaryEl = document.getElementById('dup-review-summary');

      if (!window.electronAPI || !scanBtn) return;

      function setPairCount(n) {
        if (pairCountEl) pairCountEl.textContent = String(n);
        if (pairSEl) pairSEl.textContent = (n === 1 ? '' : 's');
      }

      // Live progress for the two-stage pipeline (centroid → validate)
      if (window.electronAPI.onDupScanProgress) {
        window.electronAPI.onDupScanProgress(function (p) {
          if (!p) return;
          barWrap.style.display = 'block';
          var pct = p.total > 0 ? Math.min(100, Math.round((p.current / p.total) * 100)) : 0;
          var stageLabel = p.stage === 'validate' ? '[2/2 text overlap]' : (p.stage === 'centroid' ? '[1/2 centroid]' : '');
          if (p.phase === 'loading') {
            if (bar) bar.style.width = '0%';
            progressText.textContent = stageLabel + ' loading vectors…';
          } else if (p.phase === 'scanning') {
            if (bar) bar.style.width = pct + '%';
            progressText.textContent = stageLabel + ' ' + p.current + ' / ' + p.total + ' · ' + p.pairsFound + ' candidate' + (p.pairsFound === 1 ? '' : 's');
            setPairCount(p.pairsFound);
          } else if (p.phase === 'starting' || p.phase === 'validating') {
            if (bar) bar.style.width = pct + '%';
            var kept = p.kept || 0;
            var dropped = p.dropped || 0;
            progressText.textContent = stageLabel + ' ' + p.current + ' / ' + p.total + ' · kept ' + kept + ' · dropped ' + dropped;
            setPairCount(kept);
          } else if (p.phase === 'done') {
            if (bar) bar.style.width = '100%';
            if (typeof p.kept === 'number') {
              progressText.textContent = 'done · kept ' + p.kept + ' · dropped ' + (p.dropped || 0) + ' · ' + (p.durationMs / 1000).toFixed(1) + 's';
              setPairCount(p.kept);
            } else {
              progressText.textContent = 'done · ' + (p.pairsFound || 0) + ' pair' + ((p.pairsFound || 0) === 1 ? '' : 's') + ' · ' + (p.durationMs / 1000).toFixed(1) + 's';
              setPairCount(p.pairsFound || 0);
            }
          }
        });
      }

      // Scan button — runs the full two-stage pipeline end-to-end
      scanBtn.addEventListener('click', async function () {
        if (!window.electronAPI.dupScanEmbeddings) return;
        var minJaccard = parseFloat(thresholdInput && thresholdInput.value) || 0.8;
        if (minJaccard < 0.5) minJaccard = 0.5;
        if (minJaccard > 1.0) minJaccard = 1.0;
        scanBtn.disabled = true;
        scanBtn.textContent = 'Scanning…';
        barWrap.style.display = 'block';
        if (bar) bar.style.width = '0%';
        progressText.textContent = 'starting…';
        try {
          var result = await window.electronAPI.dupScanEmbeddings({ minJaccard: minJaccard });
          if (result && result.error) {
            progressText.textContent = 'error: ' + result.error;
          } else {
            setPairCount(result.kept || 0);
            progressText.textContent = 'done · ' + (result.candidates || 0) + ' candidates → ' + (result.kept || 0) + ' real dupes (dropped ' + (result.dropped || 0) + ') · ' + ((result.durationMs || 0) / 1000).toFixed(1) + 's · overlap≥' + minJaccard;
          }
        } catch (err) {
          progressText.textContent = 'error: ' + (err && err.message || err);
        } finally {
          scanBtn.disabled = false;
          scanBtn.textContent = 'Scan for Duplicates';
        }
      });

      // Review button
      async function openReview() {
        modal.classList.remove('hidden');
        listEl.innerHTML = '';
        summaryEl.textContent = 'loading…';
        emptyEl.style.display = 'none';
        var res = await window.electronAPI.dupListPairs(500);
        if (!res || res.error) {
          summaryEl.textContent = 'error: ' + (res && res.error || 'unknown');
          return;
        }
        var pairs = res.pairs || [];
        var stats = res.stats || { total: 0, byType: [] };
        summaryEl.textContent = stats.total + ' pair' + (stats.total === 1 ? '' : 's') + ' total' +
          (stats.byType.length ? ' — ' + stats.byType.map(function (b) { return b.match_type + ':' + b.n; }).join(', ') : '') +
          (pairs.length < stats.total ? ' · showing top ' + pairs.length : '');
        if (pairs.length === 0) {
          emptyEl.style.display = 'block';
          emptyEl.textContent = 'No duplicate pairs recorded yet. Run a scan first.';
          return;
        }
        var html = '';
        for (var i = 0; i < pairs.length; i++) {
          var p = pairs[i];
          var sim = (typeof p.similarity_score === 'number') ? p.similarity_score.toFixed(4) : '—';
          html += '<div class="dup-pair-row" data-pair-id="' + p.pair_id + '" style="padding:8px 10px; border:1px solid var(--nn-border); border-radius:6px; margin-bottom:8px; font-size:12px">' +
            '<div style="display:flex; justify-content:space-between; align-items:baseline; margin-bottom:6px">' +
              '<span style="color:var(--nn-accent); font-weight:600">sim ' + sim + '</span>' +
              '<span style="color:var(--nn-text-secondary); font-size:10px">' + escapeHtml(p.match_type) + '</span>' +
            '</div>' +
            '<div style="display:grid; grid-template-columns: 1fr 1fr; gap:8px">' +
              '<div><div style="color:var(--nn-text-secondary); font-size:10px">A · ' + escapeHtml(p.source_a) + ' · ' + p.msgs_a + ' msgs</div><div class="dup-link" data-cid="' + p.id_a + '" style="cursor:pointer; text-decoration:underline">' + escapeHtml(p.title_a || '(untitled)') + '</div></div>' +
              '<div><div style="color:var(--nn-text-secondary); font-size:10px">B · ' + escapeHtml(p.source_b) + ' · ' + p.msgs_b + ' msgs</div><div class="dup-link" data-cid="' + p.id_b + '" style="cursor:pointer; text-decoration:underline">' + escapeHtml(p.title_b || '(untitled)') + '</div></div>' +
            '</div>' +
            '<div style="margin-top:6px; display:flex; gap:6px; justify-content:flex-end">' +
              '<button class="dup-delete-pair settings-btn" data-pair-id="' + p.pair_id + '" style="font-size:10px; padding:3px 8px">Dismiss Pair</button>' +
              '<button class="dup-delete-conv settings-btn settings-btn-danger" data-cid="' + p.id_a + '" data-pair-id="' + p.pair_id + '" style="font-size:10px; padding:3px 8px">Delete A</button>' +
              '<button class="dup-delete-conv settings-btn settings-btn-danger" data-cid="' + p.id_b + '" data-pair-id="' + p.pair_id + '" style="font-size:10px; padding:3px 8px">Delete B</button>' +
            '</div>' +
          '</div>';
        }
        listEl.innerHTML = html;
      }

      function escapeHtml(s) {
        if (s == null) return '';
        return String(s).replace(/[&<>"']/g, function (c) {
          return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
        });
      }

      reviewBtn && reviewBtn.addEventListener('click', openReview);

      // Bulk "Resolve Equal" — tiebreaker cascade for same-msg-count pairs
      var resolveEqualBtn = document.getElementById('dup-resolve-equal-btn');
      if (resolveEqualBtn && window.electronAPI.dupResolveEqual) {
        resolveEqualBtn.addEventListener('click', async function () {
          var listRes = await window.electronAPI.dupListPairs(100000);
          if (!listRes || listRes.error) { alert('could not load pairs: ' + (listRes && listRes.error)); return; }
          var pairs = listRes.pairs || [];
          var equalCount = 0;
          for (var i = 0; i < pairs.length; i++) if (pairs[i].msgs_a === pairs[i].msgs_b) equalCount++;
          if (equalCount === 0) { alert('No equal-message-count pairs to resolve.'); return; }
          var msg = 'Resolve ' + equalCount + ' equal-length pair' + (equalCount===1?'':'s') + ' using tiebreakers:\n' +
            '  1. starred wins\n  2. longer total text wins\n  3. newer imported_at wins\n  4. alphabetical id (last resort)\n\n' +
            'Deletes the loser. Cascades (messages, embeddings, analysis, pair rows). Irreversible.\n\nProceed?';
          if (!confirm(msg)) return;
          resolveEqualBtn.disabled = true;
          resolveEqualBtn.textContent = 'Working…';
          try {
            var stats = await window.electronAPI.dupResolveEqual();
            if (stats && stats.error) {
              alert('error: ' + stats.error);
            } else {
              if (typeof showToast === 'function') {
                showToast('Deleted ' + stats.deleted + ' convs · by star:' + stats.resolvedByStar + ' · by text-len:' + stats.resolvedByTextLen + ' · by import:' + stats.resolvedByImportedAt + ' · by id:' + stats.resolvedById, 'success');
              }
              setPairCount(stats.pairsRemaining);
              openReview();
            }
          } catch (err) {
            alert('error: ' + (err && err.message || err));
          } finally {
            resolveEqualBtn.disabled = false;
            resolveEqualBtn.textContent = 'Resolve Equal (bulk)';
          }
        });
      }

      // Bulk "Keep Longer" — for every pair, delete the shorter conv
      var keepLongerBtn = document.getElementById('dup-keep-longer-btn');
      if (keepLongerBtn && window.electronAPI.dupKeepLonger) {
        keepLongerBtn.addEventListener('click', async function () {
          // Preview first
          var listRes = await window.electronAPI.dupListPairs(100000);
          if (!listRes || listRes.error) { alert('could not load pairs: ' + (listRes && listRes.error)); return; }
          var pairs = listRes.pairs || [];
          var toDelete = 0, equal = 0;
          for (var i = 0; i < pairs.length; i++) {
            if (pairs[i].msgs_a === pairs[i].msgs_b) equal++;
            else toDelete++;
          }
          var msg = 'For each pair, delete the conversation with fewer messages.\n\n' +
            pairs.length + ' total pairs\n' +
            '  • ' + toDelete + ' will have the shorter side deleted\n' +
            '  • ' + equal + ' are equal-length and left alone\n\n' +
            'This cascades: deleting a conversation removes its messages, embeddings, analysis, and pair rows. Irreversible.\n\n' +
            'Proceed?';
          if (!confirm(msg)) return;
          keepLongerBtn.disabled = true;
          keepLongerBtn.textContent = 'Working…';
          try {
            var stats = await window.electronAPI.dupKeepLonger();
            if (stats && stats.error) {
              alert('error: ' + stats.error);
            } else {
              if (typeof showToast === 'function') {
                showToast('Deleted ' + stats.deleted + ' shorter convs · ' + stats.skippedEqual + ' equal-length pairs remain', 'success');
              }
              setPairCount(stats.pairsRemaining);
              openReview(); // refresh the list
            }
          } catch (err) {
            alert('error: ' + (err && err.message || err));
          } finally {
            keepLongerBtn.disabled = false;
            keepLongerBtn.textContent = 'Keep Longer (bulk)';
          }
        });
      }
      modalClose && modalClose.addEventListener('click', function () { modal.classList.add('hidden'); });
      modal && modal.addEventListener('click', function (e) { if (e.target === modal) modal.classList.add('hidden'); });

      // Delegate row actions
      listEl && listEl.addEventListener('click', async function (e) {
        var t = e.target;
        if (t.classList.contains('dup-link')) {
          var cid = t.getAttribute('data-cid');
          if (cid && window.electronAPI.dbGetConversation) {
            modal.classList.add('hidden');
            // Navigate to conversation — reuse existing selectConversation if present
            if (typeof selectConversation === 'function') {
              selectConversation(cid);
            } else {
              // Fallback: dispatch a custom event the rest of the app can handle
              document.dispatchEvent(new CustomEvent('convo-lens:open-conversation', { detail: { id: cid } }));
            }
          }
          return;
        }
        if (t.classList.contains('dup-delete-pair')) {
          var pid = parseInt(t.getAttribute('data-pair-id'), 10);
          if (!isNaN(pid) && window.electronAPI.dupDeletePair) {
            await window.electronAPI.dupDeletePair(pid);
            openReview();
          }
          return;
        }
        if (t.classList.contains('dup-delete-conv')) {
          var cid2 = t.getAttribute('data-cid');
          if (cid2 && window.electronAPI.dbDeleteConversation) {
            if (confirm('Delete conversation ' + cid2 + '? This cannot be undone.')) {
              await window.electronAPI.dbDeleteConversation(cid2);
              openReview();
            }
          }
        }
      });

      // Initial pair count
      if (window.electronAPI.dupListPairs) {
        window.electronAPI.dupListPairs(1).then(function (res) {
          if (res && res.stats) setPairCount(res.stats.total);
        }).catch(function () {});
      }

      // Auto-scan completion (fired after import+embed or manual embed-all)
      if (window.electronAPI.onDupAutoScanComplete) {
        window.electronAPI.onDupAutoScanComplete(function (stats) {
          if (!stats) return;
          // Refresh total from DB (auto-scan appends, doesn't clear)
          window.electronAPI.dupListPairs(1).then(function (res) {
            if (res && res.stats) setPairCount(res.stats.total);
          });
          if (progressText) {
            progressText.textContent = 'auto-scan (' + (stats.trigger || 'event') + ') · ' +
              stats.scanned + ' new · ' + stats.pairsFound + ' new pair' + (stats.pairsFound === 1 ? '' : 's') +
              ' · ' + ((stats.durationMs || 0) / 1000).toFixed(1) + 's';
          }
          if (stats.pairsFound > 0 && typeof showToast === 'function') {
            showToast(stats.pairsFound + ' new duplicate pair' + (stats.pairsFound === 1 ? '' : 's') + ' detected', 'info');
          }
        });
      }
    })();

    // Generate Embeddings button (sidebar footer)
    var embedBtn = document.getElementById('embed-all-btn');
    if (embedBtn) {
      embedBtn.addEventListener('click', function () {
        if (!window.electronAPI || !window.electronAPI.historianEmbedAll) return;
        embedBtn.classList.add('processing');
        embedBtn.disabled = true;
        showToast('Generating embeddings...', 'info');
        window.electronAPI.historianEmbedAll().then(function (result) {
          embedBtn.classList.remove('processing');
          embedBtn.disabled = false;
          if (result && !result.error) {
            showToast('Embeddings complete: ' + (result.embedded || 0) + ' processed', 'success');
          } else {
            showToast('Embedding failed: ' + (result && result.error || 'Unknown'), 'error');
          }
        });
      });
    }

    // Source filter
    if (dom.sourceFilter) {
      dom.sourceFilter.addEventListener('change', function () {
        state.sourceFilter = dom.sourceFilter.value;
        refreshList();
      });
    }

    // ───────── Corpus Hygiene Pipeline panel ─────────
    (function bindPipelineUI() {
      var stageList = document.getElementById('pipeline-stage-list');
      var refreshBtn = document.getElementById('pipeline-refresh-btn');
      var progressText = document.getElementById('pipeline-progress-text');
      var clusterSummary = document.getElementById('cluster-summary');
      var clusterList = document.getElementById('cluster-list');
      var clusterBtn = document.getElementById('cluster-rebuild-btn');
      if (!stageList || !window.electronAPI) return;

      var STAGE_LABELS = {
        junk: 'Junk + Eval classify',
        retitle: 'Auto-retitle + metadata',
        quality: 'Quality score',
        cluster: 'Topic clusters',
        thread: 'Thread chains',
      };

      async function renderStatus() {
        var status = await window.electronAPI.pipelineStatus();
        if (!status || status.error) {
          stageList.textContent = 'error: ' + (status && status.error);
          return;
        }
        var total = status.counts.total || 0;
        var rows = '';
        var order = ['junk','retitle','quality','cluster','thread'];
        for (var i = 0; i < order.length; i++) {
          var n = order[i];
          var done = status.counts[n] || 0;
          var pct = total > 0 ? Math.round((done / total) * 100) : 0;
          var enabled = status.enabled[n] !== false;
          rows += '<div style="display:flex; align-items:center; gap:6px; padding:3px 0">' +
            '<input type="checkbox" data-stage="'+n+'"'+(enabled?' checked':'')+' class="pipeline-stage-toggle" style="margin:0" />' +
            '<span style="flex:1">'+ (STAGE_LABELS[n]||n) +'</span>' +
            '<span style="color:var(--nn-text-secondary); font-variant-numeric:tabular-nums">'+done+' / '+total+' · '+pct+'%</span>' +
            '<button class="pipeline-stage-run settings-btn" data-stage="'+n+'" style="font-size:10px; padding:2px 6px; margin-left:4px" title="Run this stage on pending convs">Run</button>' +
            '</div>';
        }
        stageList.innerHTML = rows;
      }

      async function renderClusters() {
        if (!clusterList || !window.electronAPI.pipelineGetClusters) return;
        var res = await window.electronAPI.pipelineGetClusters();
        if (!res || res.error || !res.snapshot) {
          clusterSummary.textContent = 'no cluster snapshot yet — click Rebuild';
          clusterList.innerHTML = '';
          return;
        }
        var snap = res.snapshot;
        clusterSummary.textContent = 'v' + snap.version + ' · ' + res.clusters.length + ' clusters · ' + snap.algorithm + ' · ' + (snap.created_at || '').slice(0,16).replace('T',' ');
        var html = '';
        for (var i = 0; i < res.clusters.length; i++) {
          var c = res.clusters[i];
          html += '<div style="display:flex; gap:6px; padding:2px 4px; border-bottom:1px solid var(--nn-border-subtle, #2a2a2a)">' +
            '<span style="color:var(--nn-text-secondary); min-width:24px; text-align:right">'+c.count+'</span>' +
            '<span>'+escapeHtmlLocal(c.label)+'</span>' +
            '</div>';
        }
        clusterList.innerHTML = html;
      }

      function escapeHtmlLocal(s) {
        return String(s||'').replace(/[&<>"']/g, function (c) { return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]; });
      }

      refreshBtn && refreshBtn.addEventListener('click', function () { renderStatus(); renderClusters(); });

      clusterBtn && clusterBtn.addEventListener('click', async function () {
        if (!confirm('Rebuild topic clusters from embeddings? Takes 1-3 minutes.')) return;
        clusterBtn.disabled = true; clusterBtn.textContent = 'Working…';
        try {
          var r = await window.electronAPI.pipelineRunCorpusStage('cluster', { eps: 0.03, minPts: 3, labelWithLLM: false });
          if (r && r.error) { alert('error: ' + r.error); }
          else if (typeof showToast === 'function') { showToast('Clusters rebuilt: ' + (r.clusterCount||0) + ' clusters, ' + (r.noiseCount||0) + ' noise', 'success'); }
          renderClusters(); renderStatus();
        } finally { clusterBtn.disabled = false; clusterBtn.textContent = 'Rebuild'; }
      });

      // Delegate stage toggle + run buttons
      stageList.addEventListener('click', async function (e) {
        var t = e.target;
        if (t.classList && t.classList.contains('pipeline-stage-run')) {
          var stage = t.getAttribute('data-stage');
          t.disabled = true; t.textContent = '…';
          var r = await window.electronAPI.pipelineRunStage(stage);
          if (r && r.error) alert('error: ' + r.error);
          renderStatus();
          t.disabled = false; t.textContent = 'Run';
        }
      });
      stageList.addEventListener('change', async function (e) {
        var t = e.target;
        if (t.classList && t.classList.contains('pipeline-stage-toggle')) {
          var stage = t.getAttribute('data-stage');
          await window.electronAPI.pipelineSetStageEnabled(stage, t.checked);
        }
      });

      // Progress subscription
      if (window.electronAPI.onPipelineProgress) {
        window.electronAPI.onPipelineProgress(function (p) {
          if (!p || !progressText) return;
          if (p.phase === 'stage_start') {
            progressText.textContent = 'running ' + (p.stage || '') + (p.total ? ' (' + p.total + ' items)' : '') + '…';
          } else if (p.phase === 'scanning') {
            progressText.textContent = (p.stage||'') + ': ' + p.current + ' / ' + p.total;
          } else if (p.phase === 'done' || p.phase === 'stage_done') {
            progressText.textContent = 'done ' + (p.stage||'') + (p.processed ? ' — '+p.processed+' processed' : '');
            renderStatus();
          }
        });
      }

      renderStatus();
      renderClusters();
    })();

    // Junk + Eval filter toggles
    var filterHideJunk = document.getElementById('filter-hide-junk');
    if (filterHideJunk) {
      filterHideJunk.addEventListener('change', function () {
        state.hideJunk = filterHideJunk.checked;
        refreshList();
      });
    }
    var filterHideEval = document.getElementById('filter-hide-eval');
    if (filterHideEval) {
      filterHideEval.addEventListener('change', function () {
        state.hideEval = filterHideEval.checked;
        refreshList();
      });
    }

    // Back button
    if (dom.backBtn) {
      dom.backBtn.addEventListener('click', function () {
        showListView();
      });
    }

    // Settings button
    if (dom.settingsBtn) {
      dom.settingsBtn.addEventListener('click', function () {
        if (state.settingsOpen) {
          hideSettingsModal();
        } else {
          renderSettingsModal();
        }
      });
    }

    // Settings close
    if (dom.settingsClose) {
      dom.settingsClose.addEventListener('click', function () {
        hideSettingsModal();
      });
    }

    // Settings modal event delegation
    if (dom.settingsModal) {
      dom.settingsModal.addEventListener('change', function (e) {
        var target = e.target;

        // Provider dropdown changed
        if (target.id === 'ai-provider-select' && window.electronAPI) {
          var provider = target.value;
          // Update model dropdown for this provider
          window.electronAPI.aiGetConfig().then(function (config) {
            if (config && config.providers) {
              var defaultModel = config.providers[provider] ? config.providers[provider].defaultModel : '';
              populateModelDropdown(config.providers, provider, defaultModel);
              window.electronAPI.aiSetProvider(provider, defaultModel);
              // Update auth source display
              window.electronAPI.aiGetStatus().then(function (status) {
                var authEl = document.getElementById('provider-auth-source');
                var s = status[provider];
                if (authEl && s) {
                  authEl.textContent = s.configured ? (s.authSource || 'Configured') : 'Not configured';
                  authEl.className = 'provider-status ' + (s.configured ? 'status-ok' : 'status-error');
                }
              });
            }
          });
          // Clear test status
          var testEl = document.getElementById('provider-test-status');
          if (testEl) { testEl.textContent = ''; testEl.className = 'provider-status'; }
        }

        // Model dropdown changed
        if (target.id === 'ai-model-select' && window.electronAPI) {
          var provSelect = document.getElementById('ai-provider-select');
          var prov = provSelect ? provSelect.value : 'minimax';
          window.electronAPI.aiSetProvider(prov, target.value);
        }

        // Auto-analyze toggle
        if (target.id === 'ai-auto-analyze' && window.electronAPI && window.electronAPI.aiSetEnabled) {
          window.electronAPI.aiSetEnabled(target.checked);
        }

        // Tray enabled toggle
        if (target.id === 'tray-enabled-toggle' && window.electronAPI && window.electronAPI.traySetEnabled) {
          window.electronAPI.traySetEnabled(target.checked);
          showToast(target.checked ? 'System tray enabled' : 'System tray disabled', 'info');
        }
      });

      dom.settingsModal.addEventListener('click', function (e) {
        var target = e.target;

        // Test connection
        if (target.id === 'test-provider') {
          var provSelect = document.getElementById('ai-provider-select');
          var modelSelect = document.getElementById('ai-model-select');
          var statusEl = document.getElementById('provider-test-status');
          var prov = provSelect ? provSelect.value : 'minimax';
          var mdl = modelSelect ? modelSelect.value : '';

          if (statusEl) {
            statusEl.textContent = 'Testing...';
            statusEl.className = 'provider-status status-testing';
          }
          target.disabled = true;

          window.electronAPI.aiTestConnection(prov, mdl).then(function (result) {
            target.disabled = false;
            if (statusEl) {
              if (result.ok) {
                statusEl.textContent = 'Connected (' + result.latencyMs + 'ms)';
                statusEl.className = 'provider-status status-ok';
              } else {
                statusEl.textContent = 'Failed: ' + (result.error || 'Unknown');
                statusEl.className = 'provider-status status-error';
              }
            }
          }).catch(function () {
            target.disabled = false;
            if (statusEl) {
              statusEl.textContent = 'Error';
              statusEl.className = 'provider-status status-error';
            }
          });
        }

        // Re-analyze all
        if (target.id === 'reanalyze-all' && window.electronAPI && window.electronAPI.aiAnalyzeAll) {
          target.disabled = true;
          target.textContent = 'Analyzing...';
          window.electronAPI.aiAnalyzeAll().then(function () {
            target.disabled = false;
            target.textContent = 'Re-analyze All';
            showToast('Analysis complete', 'success');
          }).catch(function (err) {
            target.disabled = false;
            target.textContent = 'Re-analyze All';
            showToast('Analysis failed: ' + (err.message || 'Unknown error'), 'error');
          });
        }

        // Save API keys
        if (target.id === 'save-api-keys' && window.electronAPI && window.electronAPI.apiKeysSave) {
          var zaiVal = (document.getElementById('apikey-zai') || {}).value || '';
          var minimaxVal = (document.getElementById('apikey-minimax') || {}).value || '';
          var saveStatusEl = document.getElementById('apikey-save-status');

          target.disabled = true;
          if (saveStatusEl) { saveStatusEl.textContent = 'Saving...'; saveStatusEl.className = 'provider-status status-testing'; }

          window.electronAPI.apiKeysSave({ zai: zaiVal.trim(), minimax: minimaxVal.trim() }).then(function (result) {
            target.disabled = false;
            if (result && result.ok) {
              if (saveStatusEl) { saveStatusEl.textContent = 'Saved'; saveStatusEl.className = 'provider-status status-ok'; }
              showToast('API keys saved', 'success');
              // Refresh auth status display
              var authSourceEl = document.getElementById('provider-auth-source');
              if (authSourceEl && window.electronAPI.aiGetStatus) {
                window.electronAPI.aiGetStatus().then(function (status) {
                  var provSelect = document.getElementById('ai-provider-select');
                  var prov = provSelect ? provSelect.value : 'minimax';
                  var cur = status[prov];
                  if (cur && cur.configured) {
                    authSourceEl.textContent = cur.authSource || 'Configured';
                    authSourceEl.className = 'provider-status status-ok';
                  } else {
                    authSourceEl.textContent = 'Not configured';
                    authSourceEl.className = 'provider-status status-error';
                  }
                });
              }
            } else {
              if (saveStatusEl) { saveStatusEl.textContent = 'Failed'; saveStatusEl.className = 'provider-status status-error'; }
              showToast('Failed to save: ' + (result && result.error || 'Unknown'), 'error');
            }
          }).catch(function () {
            target.disabled = false;
            if (saveStatusEl) { saveStatusEl.textContent = 'Error'; saveStatusEl.className = 'provider-status status-error'; }
          });
        }

        // Toggle API key visibility
        if (target.closest && target.closest('.apikey-toggle')) {
          var toggleBtn = target.closest('.apikey-toggle');
          var targetId = toggleBtn.getAttribute('data-target');
          var inp = document.getElementById(targetId);
          if (inp) {
            inp.type = inp.type === 'password' ? 'text' : 'password';
          }
        }

        // Reprocess all (analytics pipeline)
        if (target.id === 'reprocess-all-btn') {
          target.disabled = true;
          target.textContent = 'Processing...';
          if (dom.reprocessStatus) { dom.reprocessStatus.textContent = 'Running...'; dom.reprocessStatus.className = 'provider-status status-testing'; }
          if (window.electronAPI && window.electronAPI.analyticsReprocessAll) {
            window.electronAPI.analyticsReprocessAll().then(function (result) {
              target.disabled = false;
              target.textContent = 'Refresh Analysis';
              if (result && result.ok) {
                showToast('Analysis complete', 'success');
                if (dom.reprocessStatus) { dom.reprocessStatus.textContent = 'Done'; dom.reprocessStatus.className = 'provider-status status-ok'; }
              } else {
                showToast('Analysis failed: ' + (result && result.error || 'Unknown error'), 'error');
                if (dom.reprocessStatus) { dom.reprocessStatus.textContent = 'Failed'; dom.reprocessStatus.className = 'provider-status status-error'; }
              }
            });
          }
        }
      });
    }

    // Keyboard shortcuts
    document.addEventListener('keydown', function (e) {
      // Escape: close settings or go back to list
      if (e.key === 'Escape') {
        if (dom.aboutOverlay && !dom.aboutOverlay.classList.contains('hidden')) {
          closeAboutModal();
        } else if (state.settingsOpen) {
          hideSettingsModal();
        } else if (state.currentConversation) {
          showListView();
        }
      }

      // Ctrl+F / Cmd+F: focus search
      if ((e.ctrlKey || e.metaKey) && e.key === 'f') {
        e.preventDefault();
        if (dom.searchInput) {
          dom.searchInput.focus();
          dom.searchInput.select();
        }
      }

      // Ctrl+I / Cmd+I: import
      if ((e.ctrlKey || e.metaKey) && e.key === 'i') {
        e.preventDefault();
        if (window.electronAPI) {
          window.electronAPI.importFiles();
        }
      }

      // Ctrl+, / Cmd+,: settings
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault();
        if (state.settingsOpen) {
          hideSettingsModal();
        } else {
          renderSettingsModal();
        }
      }
    });

    // IPC: files imported from main process (via menu, dialog, or dropped paths)
    if (window.electronAPI && window.electronAPI.onFilesImported) {
      window.electronAPI.onFilesImported(function (result) {
        handleFilesImported(result);
      });
    }

    // IPC: import progress
    if (window.electronAPI && window.electronAPI.onImportProgress) {
      window.electronAPI.onImportProgress(function (progress) {
        if (progress) {
          showImportOverlay();
          updateImportProgress(
            progress.current || 0,
            progress.total || 0,
            progress.fileName || ''
          );
        }
      });
    }

    // IPC: AI analysis updates
    if (window.electronAPI && window.electronAPI.onAIAnalysisUpdate) {
      window.electronAPI.onAIAnalysisUpdate(function (data) {
        if (!data) return;

        // Update AI status indicator in settings if open
        var queueEl = document.getElementById('ai-queue-status');
        if (queueEl) {
          queueEl.textContent = 'Completed: ' + (data.type || 'analysis');
        }

        // If we're currently viewing this conversation, refresh the analysis display
        if (state.currentConversation && state.currentConversation.id === data.convId) {
          // Merge the new analysis into the current conversation data
          if (!state.currentConversation.analysis) {
            state.currentConversation.analysis = {};
          }
          if (data.type && data.result) {
            state.currentConversation.analysis[data.type] = { result: data.result };
          }
          renderAIInfo(state.currentConversation);
        }

        // Update the list item badge for this conversation
        var listItem = dom.conversationList.querySelector('[data-id="' + data.convId + '"]');
        if (listItem && !listItem.querySelector('.ai-badge')) {
          var metaRow = listItem.querySelector('.conv-item-meta');
          if (metaRow) {
            var aiBadge = document.createElement('span');
            aiBadge.className = 'ai-badge';
            aiBadge.textContent = 'AI';
            metaRow.appendChild(aiBadge);
          }
        }
      });
    }

    // IPC: show-settings from main process menu
    if (window.electronAPI && window.electronAPI.onShowSettings) {
      window.electronAPI.onShowSettings(function () {
        renderSettingsModal();
      });
    }

    // Historian: chat input submit on Enter
    if (dom.historianInput) {
      dom.historianInput.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' && !e.shiftKey) {
          e.preventDefault();
          var q = dom.historianInput.value.trim();
          if (q) sendHistorianQuery(q);
        }
      });
    }

    // Historian: clear session button
    if (dom.historianClearBtn) {
      dom.historianClearBtn.addEventListener('click', function () {
        if (!window.electronAPI || !window.electronAPI.historianClearSession) return;
        window.electronAPI.historianClearSession().then(function () {
          state.historianMessages = [];
          if (dom.historianMessages) dom.historianMessages.innerHTML = '';
          if (dom.historianView) dom.historianView.classList.remove('chat-active');
        }).catch(function () {
          showToast('Failed to clear historian session', 'error');
        });
      });
    }

    // Historian: generate embeddings button
    if (dom.historianEmbedBtn) {
      dom.historianEmbedBtn.addEventListener('click', function () {
        if (!window.electronAPI || !window.electronAPI.historianEmbedAll) return;
        dom.historianEmbedBtn.disabled = true;
        dom.historianEmbedBtn.textContent = 'Embedding...';
        if (dom.historianEmbedProgressText) dom.historianEmbedProgressText.textContent = 'Starting...';
        window.electronAPI.historianEmbedAll().then(function (result) {
          dom.historianEmbedBtn.disabled = false;
          dom.historianEmbedBtn.textContent = 'Generate Embeddings';
          showToast('Embedding complete: ' + (result.embedded || 0) + ' embedded', 'success');
          loadHistorianDashboard();
        }).catch(function (err) {
          dom.historianEmbedBtn.disabled = false;
          dom.historianEmbedBtn.textContent = 'Generate Embeddings';
          showToast('Embedding failed: ' + (err.message || 'Unknown error'), 'error');
        });
      });
    }

    // Historian: run full scan button
    if (dom.historianScanBtn) {
      dom.historianScanBtn.addEventListener('click', function () {
        if (!window.electronAPI || !window.electronAPI.historianRunInsights) return;
        dom.historianScanBtn.disabled = true;
        dom.historianScanBtn.textContent = 'Scanning...';
        window.electronAPI.historianRunInsights({}).then(function () {
          dom.historianScanBtn.disabled = false;
          dom.historianScanBtn.textContent = 'Run Full Scan';
          showToast('Insight scan complete', 'success');
          loadHistorianDashboard();
        }).catch(function (err) {
          dom.historianScanBtn.disabled = false;
          dom.historianScanBtn.textContent = 'Run Full Scan';
          showToast('Scan failed: ' + (err.message || 'Unknown error'), 'error');
        });
      });
    }

    // Historian: IPC tool call events (streaming tool progress)
    if (window.electronAPI && window.electronAPI.onHistorianToolCall) {
      window.electronAPI.onHistorianToolCall(function (data) {
        if (data && data.name && state.historianLoading) {
          showHistorianToolCall(data.name);
        }
      });
    }

    // Historian: IPC response events (for streaming support if added later)
    if (window.electronAPI && window.electronAPI.onHistorianResponse) {
      window.electronAPI.onHistorianResponse(function () {
        // Handled by the awaited historianQuery promise; this is a no-op for now
      });
    }

    // Historian: embedding progress events
    if (window.electronAPI && window.electronAPI.onEmbeddingProgress) {
      window.electronAPI.onEmbeddingProgress(function (data) {
        if (!data) return;
        var current = data.current || 0;
        var total = data.total || 0;
        var pct = total > 0 ? Math.round((current / total) * 100) : 0;
        if (dom.historianEmbedBar) dom.historianEmbedBar.style.width = pct + '%';
        if (dom.historianEmbedProgressText) {
          dom.historianEmbedProgressText.textContent = 'Batch: ' + current + ' / ' + total + ' (' + pct + '%)';
        }
        // Show cumulative count from DB, not batch-relative count
        if (dom.historianEmbedCount && typeof data.totalEmbedded === 'number') {
          dom.historianEmbedCount.textContent = data.totalEmbedded.toLocaleString();
        } else if (dom.historianEmbedCount) {
          dom.historianEmbedCount.textContent = current.toLocaleString();
        }
      });
    }

    // Historian: embedding complete event
    if (window.electronAPI && window.electronAPI.onEmbeddingComplete) {
      window.electronAPI.onEmbeddingComplete(function (data) {
        loadHistorianDashboard();
        if (data) {
          showToast('Embeddings done: ' + (data.embedded || 0) + ' embedded', 'success');
        }
      });
    }

    // Historian: new insight event (real-time card injection)
    if (window.electronAPI && window.electronAPI.onNewInsight) {
      window.electronAPI.onNewInsight(function (insight) {
        if (!insight || !dom.historianCardsGrid) return;
        // Remove empty state placeholder if present
        var emptyEl = dom.historianCardsGrid.querySelector('.historian-cards-empty');
        if (emptyEl) emptyEl.remove();
        // Prepend new insight card
        renderInsightCards([insight]);
        var newCard = dom.historianCardsGrid.lastElementChild;
        if (newCard) {
          dom.historianCardsGrid.insertBefore(newCard, dom.historianCardsGrid.firstChild);
        }
        // Also refresh counts
        if (window.electronAPI.historianInsightCounts) {
          window.electronAPI.historianInsightCounts().then(function (counts) {
            renderInsightCountsPanel(counts);
          }).catch(function () {});
        }
      });
    }

    // Drag and drop
    setupDragAndDrop();

    // Unified view switcher — hides everything, shows target view
    function switchView(viewName) {
      var navItems = document.querySelectorAll('.sidebar-nav-item');
      navItems.forEach(function (item) { item.classList.remove('active'); });
      var activeNav = document.querySelector('.sidebar-nav-item[data-view="' + viewName + '"]');
      if (activeNav) activeNav.classList.add('active');
      // Home nav mirrors insights (landing dashboard)
      if (viewName === 'insights') {
        var homeNav = document.querySelector('.sidebar-nav-item[data-view="home"]');
        if (homeNav) homeNav.classList.add('active');
      }

      // Hide all views
      if (dom.emptyState) dom.emptyState.classList.add('hidden');
      if (dom.historianView) dom.historianView.classList.add('hidden');
      if (dom.conversationView) dom.conversationView.classList.add('hidden');
      if (dom.analyticsView) dom.analyticsView.classList.add('hidden');
      if (dom.chatView) dom.chatView.classList.add('hidden');
      if (dom.insightsView) dom.insightsView.classList.add('hidden');

      // Show target
      if (viewName === 'chat' && dom.chatView) {
        dom.chatView.classList.remove('hidden');
      } else if (viewName === 'insights' && dom.insightsView) {
        dom.insightsView.classList.remove('hidden');
        loadHistorianDashboard();
        loadGoals();
      } else if (viewName === 'analytics' && dom.analyticsView) {
        dom.analyticsView.classList.remove('hidden');
        loadAnalyticsView();
      } else if (viewName === 'browse') {
        // Browse: show conversation list area (empty state or selected conv)
        if (state.currentConversation) {
          dom.conversationView.classList.remove('hidden');
        } else {
          dom.emptyState.classList.remove('hidden');
        }
      }
    }
    state.switchView = switchView;

    // Chat sessions sidebar
    async function loadChatSessionsList() {
      if (!window.electronAPI || !window.electronAPI.chatSessionsList) return;
      try {
        var sessions = await window.electronAPI.chatSessionsList();
        if (!dom.chatSessionsList) return;
        dom.chatSessionsList.innerHTML = '';
        if (!sessions || sessions.length === 0) {
          var empty = document.createElement('div');
          empty.style.cssText = 'padding:20px;color:var(--nn-text-tertiary);font-size:11px;text-align:center;';
          empty.textContent = 'No chats yet';
          dom.chatSessionsList.appendChild(empty);
          return;
        }
        for (var i = 0; i < sessions.length; i++) {
          var s = sessions[i];
          var item = document.createElement('div');
          item.className = 'chat-session-item';
          item.dataset.id = s.id;
          if (s.id === state.currentChatSessionId) item.classList.add('active');

          var title = document.createElement('div');
          title.className = 'chat-session-title';
          title.textContent = s.title || 'New Chat';
          item.appendChild(title);

          var meta = document.createElement('div');
          meta.className = 'chat-session-meta';
          var d = new Date(s.updated_at);
          meta.innerHTML = '<span>' + d.toLocaleDateString() + '</span><span>' + (s.message_count || 0) + ' msgs</span>';
          item.appendChild(meta);

          var del = document.createElement('button');
          del.className = 'chat-session-delete';
          del.innerHTML = '<svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor"><path d="M19 6.41L17.59 5L12 10.59L6.41 5L5 6.41L10.59 12L5 17.59L6.41 19L12 13.41L17.59 19L19 17.59L13.41 12L19 6.41Z"/></svg>';
          del.title = 'Delete';
          (function (sid) {
            del.addEventListener('click', async function (e) {
              e.stopPropagation();
              if (!confirm('Delete this chat?')) return;
              await window.electronAPI.chatSessionsDelete(sid);
              if (state.currentChatSessionId === sid) {
                state.currentChatSessionId = null;
                state.historianMessages = [];
                if (dom.historianMessages) dom.historianMessages.innerHTML = '';
              }
              loadChatSessionsList();
            });
          })(s.id);
          item.appendChild(del);

          (function (sid) {
            item.addEventListener('click', async function () {
              var result = await window.electronAPI.chatSessionsLoad(sid);
              if (result && result.messages) {
                state.currentChatSessionId = sid;
                state.historianMessages = result.messages;
                if (dom.historianMessages) dom.historianMessages.innerHTML = '';
                for (var j = 0; j < result.messages.length; j++) {
                  var m = result.messages[j];
                  renderHistorianMessage(m.role, m.content, m.toolsUsed);
                }
                loadChatSessionsList();
              }
            });
          })(s.id);

          dom.chatSessionsList.appendChild(item);
        }
      } catch (err) { console.error('Failed to load chat sessions:', err); }
    }
    state.loadChatSessionsList = loadChatSessionsList;

    // Collapse/expand right sidebar
    if (dom.chatSessionsCollapse) {
      dom.chatSessionsCollapse.addEventListener('click', function () {
        if (dom.chatSessionsSidebar) dom.chatSessionsSidebar.classList.add('collapsed');
        if (dom.chatSessionsExpand) dom.chatSessionsExpand.classList.remove('hidden');
      });
    }
    if (dom.chatSessionsExpand) {
      dom.chatSessionsExpand.addEventListener('click', function () {
        if (dom.chatSessionsSidebar) dom.chatSessionsSidebar.classList.remove('collapsed');
        if (dom.chatSessionsExpand) dom.chatSessionsExpand.classList.add('hidden');
      });
    }

    // New chat button
    if (dom.chatNewBtn) {
      dom.chatNewBtn.addEventListener('click', async function () {
        if (!window.electronAPI || !window.electronAPI.chatSessionsNew) return;
        var s = await window.electronAPI.chatSessionsNew();
        if (s && s.id) {
          state.currentChatSessionId = s.id;
          state.historianMessages = [];
          if (dom.historianMessages) dom.historianMessages.innerHTML = '';
          loadChatSessionsList();
        }
      });
    }

    // Chat nav button
    if (dom.navChatBtn) {
      dom.navChatBtn.addEventListener('click', function () {
        switchView('chat');
        loadChatSessionsList();
      });
    }
    // Insights nav button
    if (dom.navInsightsBtn) {
      dom.navInsightsBtn.addEventListener('click', function () { switchView('insights'); });
    }
    // Home nav button — same destination as Insights (the landing dashboard)
    var navHomeBtn = document.getElementById('nav-home-btn');
    if (navHomeBtn) {
      navHomeBtn.addEventListener('click', function () { switchView('insights'); });
    }
    // Browse nav button
    if (dom.navBrowseBtn) {
      dom.navBrowseBtn.addEventListener('click', function () { switchView('browse'); });
    }
    // Analytics nav button
    if (dom.navAnalyticsBtn) {
      dom.navAnalyticsBtn.addEventListener('click', function () { switchView('analytics'); });
    }

    // Analytics refresh button
    var analyticsRefreshBtn = document.getElementById('analytics-refresh-btn');
    if (analyticsRefreshBtn) {
      analyticsRefreshBtn.addEventListener('click', function () {
        loadAnalyticsView();
      });
    }

    // Goals panel
    if (document.getElementById('new-goal-btn')) {
      document.getElementById('new-goal-btn').addEventListener('click', function () {
        openGoalModal();
      });
    }
    if (dom.goalModalClose) {
      dom.goalModalClose.addEventListener('click', function () {
        closeGoalModal();
      });
    }
    if (dom.goalSaveBtn) {
      dom.goalSaveBtn.addEventListener('click', function () {
        saveGoal();
      });
    }
    if (dom.goalDeleteBtn) {
      dom.goalDeleteBtn.addEventListener('click', function () {
        if (state.editingGoal && confirm('Delete this goal?')) {
          deleteGoal(state.editingGoal.id);
        }
      });
    }
    if (dom.goalModal) {
      dom.goalModal.addEventListener('click', function (e) {
        if (e.target === dom.goalModal) closeGoalModal();
      });
    }

    // About GitHub link (no-op prevent default)
    if (document.getElementById('about-github-link')) {
      document.getElementById('about-github-link').addEventListener('click', function (e) {
        e.preventDefault();
      });
    }
  }

  // --- Test Connection Helper ------------------------------------------------

  // --- Source Import Buttons --------------------------------------------------

  function makeSourceClickHandler(sourceKey, sourceName) {
    return function () {
      if (!window.electronAPI || !window.electronAPI.importSource) return;
      var panel = document.getElementById('import-panel');
      if (panel) panel.classList.add('hidden');
      showImportOverlay('Importing ' + sourceName + ' sessions...');
      window.electronAPI.importSource(sourceKey).then(function (result) {
        hideImportOverlay();
        if (result) handleFilesImported(result);
      }).catch(function (err) {
        hideImportOverlay();
        showToast('Import failed: ' + (err.message || 'Unknown'), 'error');
      });
    };
  }

  async function populateSourceButtons() {
    if (!window.electronAPI || !window.electronAPI.getImportSources) return;

    try {
      var sources = await window.electronAPI.getImportSources();
      if (!sources) return;

      var sourceKeys = Object.keys(sources);

      // Populate sidebar import panel
      var sidebarList = document.getElementById('import-source-list');
      if (sidebarList) {
        sidebarList.innerHTML = '';
        var label = document.createElement('div');
        label.className = 'mm-import-source-label';
        label.textContent = 'AI Tools';
        sidebarList.appendChild(label);

        for (var i = 0; i < sourceKeys.length; i++) {
          var key = sourceKeys[i];
          var src = sources[key];

          var btn = document.createElement('button');
          btn.className = 'mm-import-option ' + (src.available ? 'source-available' : 'source-unavailable');
          btn.textContent = src.name + (src.available ? '' : ' (not found)');
          btn.title = src.description;

          if (src.available) {
            btn.addEventListener('click', makeSourceClickHandler(key, src.name));
          }

          sidebarList.appendChild(btn);
        }
      }

      // Also populate welcome screen buttons if visible
      var welcomeContainer = document.getElementById('source-buttons');
      if (welcomeContainer) {
        welcomeContainer.innerHTML = '';
        for (var j = 0; j < sourceKeys.length; j++) {
          var k = sourceKeys[j];
          var s = sources[k];

          var wBtn = document.createElement('button');
          wBtn.className = 'mighty-fp-suggestion-btn ' + (s.available ? 'source-btn-available' : 'source-btn-unavailable');
          wBtn.textContent = s.name + (s.available ? '' : ' (not found)');
          wBtn.title = s.description;

          if (s.available) {
            wBtn.addEventListener('click', makeSourceClickHandler(k, s.name));
          }

          welcomeContainer.appendChild(wBtn);
        }
      }
    } catch (err) {
      console.error('Failed to load import sources:', err);
    }
  }

  // --- Initialization --------------------------------------------------------

  async function init() {
    cacheDom();
    setupEventListeners();

    // Verify electronAPI is available
    if (!window.electronAPI) {
      console.warn('electronAPI not available - running outside Electron or preload failed');
      if (dom.emptyState) dom.emptyState.classList.remove('hidden');
      if (dom.conversationView) dom.conversationView.classList.add('hidden');
      return;
    }

    // Populate source import buttons
    populateSourceButtons();

    // Load initial data from database
    try {
      var stats = await window.electronAPI.dbGetStats();
      if (stats && stats.conversationCount > 0) {
        await refreshList();
        await updateStatsBar();
        await updateSourceFilterDropdown();
        loadGoals();
        restoreHistorianSession();
        // Default landing page: Insights
        if (state.switchView) state.switchView('insights');
      } else {
        // No data yet — show empty/import view
        if (dom.emptyState) dom.emptyState.classList.remove('hidden');
        if (dom.historianView) dom.historianView.classList.add('hidden');
        if (dom.chatView) dom.chatView.classList.add('hidden');
        if (dom.insightsView) dom.insightsView.classList.add('hidden');
      }
    } catch (err) {
      console.error('Failed to load initial data:', err);
      if (dom.emptyState) dom.emptyState.classList.remove('hidden');
    }

    if (dom.conversationView) {
      dom.conversationView.classList.add('hidden');
    }
  }

  // ─── Analytics ────────────────────────────────────────────────────────

  var _charts = {};

  function loadAnalyticsView() {
    if (!window.electronAPI || !window.electronAPI.analyticsGetData) return;

    window.electronAPI.analyticsGetData().then(function (data) {
      if (!data || data.error) return;
      state.analyticsData = data;

      var stats = data.stats || {};
      var el;
      el = document.getElementById('stat-total-messages');
      if (el) el.textContent = (stats.totalMessages || 0).toLocaleString();
      el = document.getElementById('stat-avg-sentiment');
      if (el) el.textContent = typeof stats.avgSentiment === 'number' ? stats.avgSentiment.toFixed(2) : '—';
      el = document.getElementById('stat-top-skill');
      if (el) el.textContent = stats.topSkill || '—';
      el = document.getElementById('stat-achievement-count');
      if (el) el.textContent = (stats.achievementCount || 0).toLocaleString();

      if (typeof Chart !== 'undefined') {
        Chart.defaults.color = '#9aa0a6';
        Chart.defaults.borderColor = 'rgba(255,255,255,0.06)';
      }

      renderSentimentChart(data.sentimentTimeline || []);
      renderSkillsChart(data.topSkills || []);
      renderSourcesChart(data.activityBySource || []);
      renderActivityChart(data.conversationsOverTime || []);
    });
  }

  function destroyChart(id) {
    if (_charts[id]) { _charts[id].destroy(); _charts[id] = null; }
  }

  function renderSentimentChart(timeline) {
    var canvas = document.getElementById('chart-sentiment');
    if (!canvas || typeof Chart === 'undefined') return;
    destroyChart('sentiment');

    var labels = timeline.map(function (t) { return t.date; });
    var values = timeline.map(function (t) { return t.avg_score; });

    _charts['sentiment'] = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels.length > 0 ? labels : ['No data'],
        datasets: [{
          label: 'Avg Sentiment',
          data: values.length > 0 ? values : [0],
          borderColor: 'rgba(0, 229, 255, 0.8)',
          backgroundColor: 'rgba(0, 229, 255, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 2,
          pointHoverRadius: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { grid: { color: 'rgba(255,255,255,0.06)' } },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }
        },
        plugins: { legend: { display: false } }
      }
    });
  }

  function renderSkillsChart(skills) {
    var canvas = document.getElementById('chart-skills');
    if (!canvas || typeof Chart === 'undefined') return;
    destroyChart('skills');

    var labels = skills.slice(0, 10).map(function (s) { return s.skill; });
    var values = skills.slice(0, 10).map(function (s) { return s.totalFrequency; });

    _charts['skills'] = new Chart(canvas, {
      type: 'bar',
      data: {
        labels: labels.length > 0 ? labels : ['No data'],
        datasets: [{
          label: 'Mentions',
          data: values.length > 0 ? values : [0],
          backgroundColor: 'rgba(0, 229, 255, 0.6)',
          borderColor: 'rgba(0, 229, 255, 0.8)',
          borderWidth: 1,
          borderRadius: 3
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        indexAxis: 'y',
        scales: {
          x: { grid: { color: 'rgba(255,255,255,0.06)' } },
          y: { grid: { display: false } }
        },
        plugins: { legend: { display: false } }
      }
    });
  }

  function renderSourcesChart(sources) {
    var canvas = document.getElementById('chart-sources');
    if (!canvas || typeof Chart === 'undefined') return;
    destroyChart('sources');

    var labels = sources.map(function (s) { return s.source; });
    var values = sources.map(function (s) { return s.count; });
    var colors = ['rgba(0,229,255,0.7)', 'rgba(167,139,250,0.7)', 'rgba(52,211,153,0.7)', 'rgba(251,191,36,0.7)', 'rgba(96,165,250,0.7)', 'rgba(248,113,113,0.7)'];

    _charts['sources'] = new Chart(canvas, {
      type: 'doughnut',
      data: {
        labels: labels.length > 0 ? labels : ['No data'],
        datasets: [{
          data: values.length > 0 ? values : [1],
          backgroundColor: colors.slice(0, labels.length || 1),
          borderWidth: 0
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        cutout: '60%',
        plugins: {
          legend: { position: 'right', labels: { boxWidth: 10, padding: 8, font: { size: 11 } } }
        }
      }
    });
  }

  function renderActivityChart(activity) {
    var canvas = document.getElementById('chart-activity');
    if (!canvas || typeof Chart === 'undefined') return;
    destroyChart('activity');

    var labels = activity.map(function (a) { return a.date; });
    var values = activity.map(function (a) { return a.count; });

    _charts['activity'] = new Chart(canvas, {
      type: 'line',
      data: {
        labels: labels.length > 0 ? labels : ['No data'],
        datasets: [{
          label: 'Conversations',
          data: values.length > 0 ? values : [0],
          borderColor: 'rgba(167, 139, 250, 0.8)',
          backgroundColor: 'rgba(167, 139, 250, 0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 2,
          pointHoverRadius: 4
        }]
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        scales: {
          y: { grid: { color: 'rgba(255,255,255,0.06)' }, beginAtZero: true },
          x: { grid: { display: false }, ticks: { maxTicksLimit: 8 } }
        },
        plugins: { legend: { display: false } }
      }
    });
  }

  // ─── Goals ────────────────────────────────────────────────────────────

  function loadGoals() {
    if (!window.electronAPI || !window.electronAPI.goalsGet) return;

    window.electronAPI.goalsGet({}).then(function (goals) {
      state.goals = goals || [];
      renderGoals(state.goals);
    });
  }

  function renderGoals(goals) {
    if (!dom.goalsList) return;

    if (!goals || goals.length === 0) {
      dom.goalsList.innerHTML = '<div class="goals-empty">No goals yet</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < goals.length; i++) {
      var g = goals[i];
      var progress = g.target_value > 0 ? Math.min(100, Math.round((g.current_value / g.target_value) * 100)) : 0;
      var statusClass = 'goal-status-' + (g.status || 'open');
      html += '<div class="goal-item" data-goal-id="' + g.id + '">';
      html += '<div class="goal-item-header">';
      html += '<span class="goal-item-title">' + escapeHtml(g.title) + '</span>';
      html += '<span class="goal-status-badge ' + statusClass + '">' + escapeHtml(g.status || 'open') + '</span>';
      html += '</div>';
      if (g.target_value > 0) {
        html += '<div class="goal-progress-bar"><div class="goal-progress-fill" style="width:' + progress + '%"></div></div>';
      }
      html += '</div>';
    }
    dom.goalsList.innerHTML = html;

    dom.goalsList.querySelectorAll('.goal-item').forEach(function (el) {
      el.addEventListener('click', function () {
        var goalId = parseInt(el.getAttribute('data-goal-id'), 10);
        var goal = state.goals.find(function (g) { return g.id === goalId; });
        if (goal) openGoalModal(goal);
      });
    });
  }

  function openGoalModal(goal) {
    if (!dom.goalModal) return;
    state.editingGoal = goal || null;

    dom.goalModalTitle.textContent = goal ? 'Edit Goal' : 'New Goal';
    dom.goalTitleInput.value = goal ? (goal.title || '') : '';
    dom.goalDescInput.value = goal ? (goal.description || '') : '';
    dom.goalTargetInput.value = goal ? (goal.target_value || '') : '';
    dom.goalUnitInput.value = goal ? (goal.unit || '') : '';
    dom.goalDeadlineInput.value = goal ? (goal.deadline || '') : '';
    dom.goalStatusSelect.value = goal ? (goal.status || 'open') : 'open';
    dom.goalDeleteBtn.classList.toggle('hidden', !goal);
    dom.goalModal.classList.remove('hidden');
  }

  function closeGoalModal() {
    if (dom.goalModal) dom.goalModal.classList.add('hidden');
    state.editingGoal = null;
  }

  function saveGoal() {
    var title = dom.goalTitleInput.value.trim();
    if (!title) { showToast('Title is required', 'error'); return; }

    var data = {
      title: title,
      description: dom.goalDescInput.value.trim() || null,
      targetValue: parseFloat(dom.goalTargetInput.value) || null,
      currentValue: state.editingGoal ? (state.editingGoal.current_value || 0) : 0,
      unit: dom.goalUnitInput.value.trim() || null,
      status: dom.goalStatusSelect.value,
      deadline: dom.goalDeadlineInput.value || null
    };

    var promise;
    if (state.editingGoal) {
      promise = window.electronAPI.goalsUpdate(state.editingGoal.id, data);
    } else {
      promise = window.electronAPI.goalsCreate(data);
    }

    promise.then(function (result) {
      if (result && result.error) {
        showToast('Failed: ' + result.error, 'error');
      } else {
        showToast(state.editingGoal ? 'Goal updated' : 'Goal created', 'success');
        closeGoalModal();
        loadGoals();
      }
    });
  }

  function deleteGoal(id) {
    window.electronAPI.goalsDelete(id).then(function (result) {
      if (result && result.ok) {
        showToast('Goal deleted', 'info');
        closeGoalModal();
        loadGoals();
      }
    });
  }

  // ─── Settings Extensions ──────────────────────────────────────────────

  function loadSettingsExtensions() {
    if (dom.trayEnabledToggle && window.electronAPI && window.electronAPI.settingsGet) {
      window.electronAPI.settingsGet('tray_enabled').then(function (val) {
        dom.trayEnabledToggle.checked = (val === 'true');
      });
    }

    if (dom.importHistoryList && window.electronAPI && window.electronAPI.importsGetRecent) {
      window.electronAPI.importsGetRecent(10).then(function (imports) {
        renderImportHistory(imports || []);
      });
    }
  }

  function renderImportHistory(imports) {
    if (!dom.importHistoryList) return;

    if (!imports || imports.length === 0) {
      dom.importHistoryList.innerHTML = '<div class="goals-empty">No import history</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < imports.length; i++) {
      var imp = imports[i];
      var dotClass = 'status-' + (imp.status || 'completed');
      var dateStr = imp.started_at ? new Date(imp.started_at).toLocaleDateString() : '';
      html += '<div class="import-history-item">';
      html += '<span class="import-history-dot ' + dotClass + '"></span>';
      html += '<span class="import-history-text">' + escapeHtml(imp.source_type || 'file') + '</span>';
      html += '<span class="import-history-count">' + (imp.conversation_count || 0) + ' convs</span>';
      html += '<span class="import-history-date">' + escapeHtml(dateStr) + '</span>';
      html += '</div>';
    }
    dom.importHistoryList.innerHTML = html;
  }

  // --- Boot ------------------------------------------------------------------

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();

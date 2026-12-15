(() => {
  const $ = id => document.getElementById(id);
  let dashboard = null;
  let selectedCustomer = null;
  let events = null;
  const escapeText = value => String(value ?? '');
  const fmtTime = value => value ? new Date(value).toLocaleString() : '—';
  const remaining = until => {
    const ms = Math.max(0, Number(until) - Date.now());
    const mins = Math.floor(ms / 60000), secs = Math.floor((ms % 60000) / 1000);
    return `${mins}m ${String(secs).padStart(2,'0')}s remaining`;
  };

  const pageNames = {
    overview: 'Overview', takeovers: 'Human takeovers',
    customers: 'Customers', chat: 'Chat with James', whatsapp: 'WhatsApp'
  };
  function showView(name, updateHash = true) {
    if (!pageNames[name]) name = 'overview';
    document.querySelectorAll('.view').forEach(el => el.hidden = el.id !== `view-${name}`);
    document.querySelectorAll('.nav-item').forEach(el => el.classList.toggle('active', el.dataset.view === name));
    $('currentPage').textContent = pageNames[name];
    if (updateHash && location.hash !== `#${name}`) history.replaceState(null, '', `#${name}`);
    if (name === 'customers') renderCustomers();
    if (name === 'chat') renderOwnerChat();
    if (name === 'whatsapp') refreshStatus();
  }
  document.querySelectorAll('.nav-item').forEach(el => el.addEventListener('click', () => showView(el.dataset.view)));
  document.querySelectorAll('[data-goto]').forEach(el => el.addEventListener('click', () => showView(el.dataset.goto)));
  const initialPage = location.hash.replace('#', '');
  showView(pageNames[initialPage] ? initialPage : 'overview', false);

  function renderTakeovers(target, entries) {
    const root = $(target);
    if (!entries.length) { root.innerHTML = '<p class="empty">No active takeovers.</p>'; return; }
    root.replaceChildren();
    entries.forEach(entry => {
      const row = document.createElement('article');
      row.className = 'list-row';
      const main = document.createElement('div'); main.className = 'list-main';
      const name = document.createElement('strong'); name.textContent = entry.name || entry.number;
      const meta = document.createElement('small'); meta.textContent = `${entry.number || 'Phone number unavailable'} · Started ${fmtTime(entry.startedAt)}`;
      main.append(name, meta);
      const actions = document.createElement('div'); actions.className = 'list-actions';
      const timer = document.createElement('span'); timer.className = 'remaining'; timer.textContent = remaining(entry.until);
      const button = document.createElement('button'); button.className = 'resume-button'; button.textContent = 'Resume James';
      button.addEventListener('click', () => resumeOne(entry.number, button));
      actions.append(timer, button); row.append(main, actions); root.append(row);
    });
  }

  function renderStats(data) {
    const connected = data.whatsapp?.connected;
    $('connectionDot').className = 'dot ' + (connected ? 'online' : 'offline');
    $('connectionLabel').textContent = connected ? 'WhatsApp connected' : `WhatsApp ${data.whatsapp?.status || 'offline'}`;
    $('waStat').textContent = connected ? 'Connected' : 'Offline';
    $('waDetail').textContent = data.whatsapp?.message || 'No connection information';
    $('pauseStat').textContent = data.takeovers.length;
    $('takeoverCount').textContent = data.takeovers.length;
    $('takeoverPageCount').textContent = `${data.takeovers.length} active`;
    $('directoryCount').textContent = `${data.customers.length} saved contact${data.customers.length === 1 ? '' : 's'}`;
    $('customerStat').textContent = data.customers.length;
    $('geminiStat').textContent = data.gemini?.configured ? 'Configured' : 'Not configured';
    $('geminiDetail').textContent = data.gemini?.eligibleConfiguredModels?.length
      ? `${data.gemini.eligibleConfiguredModels.length} configured model(s)`
      : 'No eligible model configured';
    $('waBadge').textContent = String(data.whatsapp?.status || 'unknown').toUpperCase();
    $('waMessage').textContent = data.whatsapp?.message || 'No connection information';
    $('connectionState').style.background = connected ? '#21945b' : '#d69b36';
    $('reconnectButton').disabled = connected;
    $('pairNewButton').disabled = connected;
  }

  function renderCustomers() {
    if (!dashboard) return;
    const query = $('customerSearch').value.trim().toLowerCase();
    const list = $('customerList'); list.replaceChildren();
    const customers = dashboard.customers.filter(c =>
      `${c.name || ''} ${c.number || ''}`.toLowerCase().includes(query));
    if (!customers.length) { list.innerHTML = '<p class="empty">No matching customers.</p>'; return; }
    customers.forEach(customer => {
      const button = document.createElement('button');
      button.className = 'customer-item' + (selectedCustomer?.number === customer.number ? ' selected' : '');
      const title = document.createElement('strong'); title.textContent = customer.name || customer.number;
      const detail = document.createElement('small'); detail.textContent = `${customer.number || 'Phone number unavailable'} · ${customer.messageCount} messages`;
      button.append(title, detail);
      button.addEventListener('click', () => loadConversation(customer.number));
      list.append(button);
    });
  }

  async function loadConversation(number) {
    selectedCustomer = dashboard.customers.find(c => c.number === number) || { number };
    renderCustomers();
    const panel = $('conversationPanel'); panel.innerHTML = '<p class="empty">Loading conversation…</p>';
    try {
      const response = await fetch(`/api/customers/${encodeURIComponent(number)}/messages`, { cache:'no-store' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not load conversation.');
      panel.replaceChildren();
      const title = document.createElement('div'); title.className = 'conversation-title';
      const strong = document.createElement('strong'); strong.textContent = data.customer.name || data.customer.number;
      const small = document.createElement('small'); small.textContent = data.customer.number || 'Phone number unavailable';
      title.append(strong, small); panel.append(title);
      data.messages.forEach(message => {
        const bubble = document.createElement('div');
        bubble.className = `message ${['assistant','human'].includes(message.role) ? message.role : 'user'}`;
        bubble.textContent = message.text;
        const meta = document.createElement('span'); meta.className = 'message-meta';
        meta.textContent = `${message.role} · ${fmtTime(message.at)}`;
        bubble.append(meta); panel.append(bubble);
      });
      panel.scrollTop = panel.scrollHeight;
    } catch (error) { panel.textContent = error.message; }
  }

  function renderOwnerChat() {
    if (!dashboard) return;
    const root = $('ownerMessages'); root.replaceChildren();
    const history = dashboard.ownerChat || [];
    if (!history.length) {
      const welcome = document.createElement('div'); welcome.className = 'chat-bubble james';
      welcome.textContent = "Hello. I'm James. I can help you review the dashboard and customer activity.";
      root.append(welcome);
    }
    history.forEach(item => {
      const bubble = document.createElement('div');
      bubble.className = `chat-bubble ${item.role === 'user' ? 'owner' : 'james'}`;
      bubble.textContent = item.text;
      root.append(bubble);
    });
    root.scrollTop = root.scrollHeight;
  }

  async function refreshStatus() {
    try {
      const response = await fetch('/api/status', { cache:'no-store' });
      if (!response.ok) return;
      const data = await response.json();
      if (dashboard) {
        dashboard.whatsapp = data;
        renderStats(dashboard);
      }
      $('qrImage').hidden = !data.qrImage;
      $('qrImage').src = data.qrImage || '';
      $('qrArea').querySelector('.qr-placeholder').hidden = Boolean(data.qrImage);
      if (!data.qrImage) $('qrArea').querySelector('.qr-placeholder').textContent =
        data.connected ? 'WhatsApp is linked. No QR code is needed.' : 'QR code will appear here when pairing is required.';
      $('waMessage').textContent = data.message || data.status;
      $('waBadge').textContent = String(data.status || 'unknown').toUpperCase();
    } catch {}
  }

  async function refreshDashboard() {
    try {
      const response = await fetch('/api/dashboard', { cache:'no-store' });
      if (!response.ok) throw new Error('Could not load the dashboard.');
      dashboard = await response.json();
      renderStats(dashboard);
      renderTakeovers('takeoverList', dashboard.takeovers);
      renderTakeovers('overviewTakeovers', dashboard.takeovers.slice(0, 4));
      renderCustomers();
      if (document.getElementById('view-chat') && !document.getElementById('view-chat').hidden) renderOwnerChat();
      if (selectedCustomer) await loadConversation(selectedCustomer.number);
    } catch (error) { $('waDetail').textContent = error.message; }
  }

  async function resumeOne(number, button) {
    if (!window.confirm(`Bring James back online for ${number}?`)) return;
    button.disabled = true; button.textContent = 'Resuming…';
    try {
      const response = await fetch(`/api/takeovers/${encodeURIComponent(number)}/resume`, {
        method:'POST', headers:{'Content-Type':'application/json'}, body:'{}'
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not resume James.');
      await refreshDashboard();
    } catch (error) { window.alert(error.message); button.disabled = false; button.textContent = 'Resume James'; }
  }

  $('resumeAllButton').addEventListener('click', async () => {
    if (!window.confirm('Resume James for every customer currently under human takeover?')) return;
    $('resumeAllButton').disabled = true;
    try {
      const response = await fetch('/api/takeovers/resume-all', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'Could not resume customers.');
      await refreshDashboard();
    } catch (error) { window.alert(error.message); }
    finally { $('resumeAllButton').disabled = false; }
  });

  $('customerSearch').addEventListener('input', renderCustomers);
  $('reloadButton').addEventListener('click', refreshDashboard);

  $('ownerChatForm').addEventListener('submit', async event => {
    event.preventDefault();
    const input = $('ownerChatInput');
    const message = input.value.trim();
    if (!message) return;
    input.value = '';
    if (!dashboard) return;
    dashboard.ownerChat.push({ role:'user', text:message, at:Date.now() });
    renderOwnerChat();
    const send = event.submitter || $('ownerChatForm').querySelector('button');
    send.disabled = true;
    try {
      const response = await fetch('/api/owner-chat', {
        method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({ message })
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || 'James could not reply.');
      dashboard.ownerChat.push({ role:'assistant', text:data.reply, at:Date.now() });
      renderOwnerChat();
    } catch (error) {
      dashboard.ownerChat.push({ role:'assistant', text:`I couldn't process that message: ${error.message}`, at:Date.now() });
      renderOwnerChat();
    } finally { send.disabled = false; input.focus(); }
  });

  $('reconnectButton').addEventListener('click', async () => {
    $('reconnectButton').disabled = true;
    try {
      const response = await fetch('/api/reconnect', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
      const data = await response.json();
      $('waMessage').textContent = data.message || 'Reconnect requested.';
    } catch (error) { $('waMessage').textContent = error.message; }
    await refreshStatus();
  });
  $('pairNewButton').addEventListener('click', async () => {
    if (!window.confirm('Pair a new WhatsApp device? Only WhatsApp session credentials will be reset. Customer data will be preserved.')) return;
    $('pairNewButton').disabled = true;
    try {
      const response = await fetch('/api/pair-new', { method:'POST', headers:{'Content-Type':'application/json'}, body:'{}' });
      const data = await response.json();
      $('waMessage').textContent = data.message || 'Fresh pairing requested.';
    } catch (error) { $('waMessage').textContent = error.message; }
    await refreshStatus();
  });

  function connectEvents() {
    if (events) events.close();
    events = new EventSource('/events');
    events.addEventListener('status', event => {
      try {
        const data = JSON.parse(event.data);
        $('connectionDot').className = 'dot ' + (data.connected ? 'online' : 'offline');
        $('connectionLabel').textContent = data.connected ? 'WhatsApp connected' : `WhatsApp ${data.status}`;
        if (dashboard) { dashboard.whatsapp = data; renderStats(dashboard); }
        $('waMessage').textContent = data.message || '';
        $('waBadge').textContent = String(data.status || 'unknown').toUpperCase();
        $('qrImage').hidden = !data.qrImage;
        $('qrImage').src = data.qrImage || '';
        $('qrArea').querySelector('.qr-placeholder').hidden = Boolean(data.qrImage);
      } catch {}
    });
    events.onerror = () => { $('connectionLabel').textContent = 'Live updates reconnecting…'; };
  }

  window.addEventListener('hashchange', () => showView(location.hash.replace('#', ''), false));
  refreshDashboard();
  refreshStatus();
  connectEvents();
  setInterval(refreshDashboard, 15000);
  setInterval(refreshStatus, 15000);
})();
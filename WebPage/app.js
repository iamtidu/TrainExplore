(() => {
  const state = {
    meta: null,
    trains: [],
    stations: [],
    stationByCode: new Map(),
    intercityRoutes: {},
    local: null,
    localLineMap: new Map(),
    localStationMap: new Map(),
    localStationByCode: new Map(),
    localCalendarMap: new Map(),
    selectedTrainNo: null,
    selectedStationCode: null,
    selectedTripKey: null,
    activeRouteMap: null,
    routeMaps: {},
    ftConnections: [],
  };

  const MAX_RENDER = 100;

  const CLASS_LABELS = {
    '1A': '1A · AC First Class',
    '2A': '2A · AC 2 Tier',
    '3A': '3A · AC 3 Tier',
    '3E': '3E · AC 3 Economy',
    SL: 'SL · Sleeper',
    GN: 'GN · General / Unreserved',
    '2S': '2S · Second Sitting',
    CC: 'CC · AC Chair Car',
    EC: 'EC · Executive Chair Car',
    EA: 'EA · Executive Anubhuti',
    FC: 'FC · First Class',
  };

  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function debounce(fn, ms = 140) {
    let t;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), ms);
    };
  }

  function formatSecondsToHHMM(totalSec) {
    const s = ((totalSec % 86400) + 86400) % 86400;
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
  }

  function getReferenceSeconds() {
    const val = $('localClockInput').value;
    if (!val) {
      const now = new Date();
      return now.getHours() * 3600 + now.getMinutes() * 60 + now.getSeconds();
    }
    const [hh, mm] = val.split(':').map(Number);
    return (hh || 0) * 3600 + (mm || 0) * 60;
  }

  function setClockToNow() {
    const now = new Date();
    $('localClockInput').value = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
  }

  const UI_STATE_KEY = 'rail_explore_ui_state';
  function loadUiState() {
    try {
      return JSON.parse(sessionStorage.getItem(UI_STATE_KEY) || '{}');
    } catch (_) {
      return {};
    }
  }
  function saveUiState(patch) {
    try {
      const cur = loadUiState();
      sessionStorage.setItem(UI_STATE_KEY, JSON.stringify({ ...cur, ...patch }));
    } catch (_) {}
  }

  function destroyRouteMap(containerId) {
    if (state.routeMaps[containerId]) {
      try { state.routeMaps[containerId].remove(); } catch (_) {}
      delete state.routeMaps[containerId];
    }
  }

  function refreshRouteMap(containerId) {
    const m = state.routeMaps[containerId];
    if (!m) return;
    setTimeout(() => {
      try {
        m.invalidateSize();
        if (m._fitRouteFn) m._fitRouteFn();
      } catch (_) {}
    }, 60);
  }

  function switchTab(tabName) {
    document.querySelectorAll('.tab-btn').forEach((b) => {
      const active = b.dataset.tab === tabName;
      b.classList.toggle('active', active);
      b.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('.tab-panel').forEach((p) => {
      p.classList.toggle('active', p.id === `tab-${tabName}`);
    });
    saveUiState({ activeTab: tabName });
    const panel = $(`tab-${tabName}`);
    if (panel) {
      Object.keys(state.routeMaps).forEach((cid) => {
        const el = $(cid);
        if (el && panel.contains(el)) refreshRouteMap(cid);
      });
    }
  }

  document.querySelectorAll('.tab-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  // Restore saved tab & inputs immediately on load so refresh stays in place
  (() => {
    const saved = loadUiState();
    if (saved.activeTab && ['trains', 'fromto', 'local'].includes(saved.activeTab)) {
      switchTab(saved.activeTab);
    }
    if (saved.ftFrom && $('ftFromInput')) $('ftFromInput').value = saved.ftFrom;
    if (saved.ftTo && $('ftToInput')) $('ftToInput').value = saved.ftTo;
    if (saved.ftDate && $('ftDateInput')) $('ftDateInput').value = saved.ftDate;
    if (saved.ftMaxTrains && $('ftMaxTrains')) $('ftMaxTrains').value = saved.ftMaxTrains;
    if (saved.localFrom && $('localFromInput')) $('localFromInput').value = saved.localFrom;
    if (saved.localTo && $('localToInput')) $('localToInput').value = saved.localTo;
    if (typeof saved.onlyLiveNow === 'boolean' && $('onlyLiveNowCheck')) $('onlyLiveNowCheck').checked = saved.onlyLiveNow;
    if (saved.localClock && $('localClockInput')) $('localClockInput').value = saved.localClock;
  })();

  function setProgress(pct) {
    const bar = $('loadingProgress');
    if (bar) bar.style.width = `${pct}%`;
  }

  // Load JSON datasets
  async function loadAllData() {
    try {
      setProgress(15);
      const metaRes = await fetch('../train_data/metadata.json');
      if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status} loading metadata.json`);
      state.meta = await metaRes.json();

      setProgress(40);
      const [trainsRes, stationsRes] = await Promise.all([
        fetch('../train_data/trains.json'),
        fetch('../train_data/stations.json'),
      ]);

      const trainsJson = await trainsRes.json();
      const stationsJson = await stationsRes.json();
      state.trains = trainsJson.trains || [];
      state.stations = stationsJson.stations || [];
      for (const stn of state.stations) {
        if (stn.station_code) state.stationByCode.set(stn.station_code.toUpperCase(), stn);
      }

      populateAllStationDatalist();

      setProgress(60);
      const routesRes = await fetch('../train_data/intercity_routes.json');
      if (routesRes.ok) {
        const routesJson = await routesRes.json();
        state.intercityRoutes = routesJson.routes || {};
      }
      const savedUi = loadUiState();
      const restoreSubTab = (paneId) => {
        const sub = savedUi[`subtab_${paneId}`];
        if (!sub) return;
        const btn = $(paneId)?.querySelector(`.detail-tab-btn[data-subtab="${sub}"]`);
        if (btn && !btn.classList.contains('active')) btn.click();
      };

      if (state.selectedTrainNo && !state.selectedTrainNo.startsWith('LOCAL:')) {
        showTrainDetail(state.selectedTrainNo, 'trainDetailPane');
      } else if (state.trains.length) {
        const pool = state.trains.filter((t) => (t.popularity || 0) >= 300 && t.coach_position && state.intercityRoutes[t.train_no]);
        const pickFrom = pool.length ? pool : state.trains;
        const freshPool = pickFrom.length > 1 && savedUi.selectedTrainNo
          ? pickFrom.filter((t) => t.train_no !== savedUi.selectedTrainNo)
          : pickFrom;
        const randomTrain = freshPool[Math.floor(Math.random() * freshPool.length)];
        if (randomTrain) showTrainDetail(randomTrain.train_no, 'trainDetailPane');
      }

      if (savedUi.ftFrom && savedUi.ftTo) {
        renderFromToResults();
        if (savedUi.ftSelectedConnIdx !== null && savedUi.ftSelectedConnIdx !== undefined && state.ftConnections[savedUi.ftSelectedConnIdx]) {
          showConnectionDetail(savedUi.ftSelectedConnIdx);
          if (savedUi.activeTab === 'fromto') restoreSubTab('ftDetailPane');
        } else if (savedUi.ftSelectedTrainNo) {
          showTrainDetail(savedUi.ftSelectedTrainNo, 'ftDetailPane');
          if (savedUi.activeTab === 'fromto') restoreSubTab('ftDetailPane');
        }
      }

      setProgress(80);
      const localRes = await fetch('../train_data/local_transit_schedule.json');
      state.local = await localRes.json();

      for (const l of state.local.lines) state.localLineMap.set(l.id, l);
      for (const s of state.local.stations) {
        state.localStationMap.set(s.id, s);
        if (s.code) {
          const codeKey = s.code.toUpperCase();
          if (!state.localStationByCode.has(codeKey)) state.localStationByCode.set(codeKey, []);
          state.localStationByCode.get(codeKey).push(s.id);
        }
      }
      for (const c of state.local.calendars) state.localCalendarMap.set(c.id, c);

      populateLocalFilters();
      if (savedUi.localLine && $('localLineSelect')) $('localLineSelect').value = savedUi.localLine;
      renderLocalResults();
      if (savedUi.selectedTripKey) {
        showLocalTripDetail(savedUi.selectedTripKey);
        if (savedUi.activeTab === 'local') restoreSubTab('localDetailPane');
      }

      setProgress(100);
      setTimeout(() => $('loadingBanner').classList.add('hidden'), 250);
    } catch (err) {
      const banner = $('loadingBanner');
      if (banner) banner.textContent = `Failed to load data: ${err.message}`;
      console.error(err);
    }
  }

  // ==================== TRAINS TAB (NAVBAR DROPDOWN SEARCH) ====================
  function renderNavDropdown(showWhenEmpty = false) {
    const qRaw = $('trainSearchInput').value.trim();
    const q = qRaw.toLowerCase();
    const dropdown = $('navSearchDropdown');
    if (!dropdown) return;

    if (!q && !showWhenEmpty) {
      dropdown.classList.add('hidden');
      return;
    }

    const toMatch = qRaw.match(/^(.+?)\s+(?:to|->|→)\s+(.+)$/i);
    let routeQuickHtml = '';
    if (toMatch) {
      const fQ = toMatch[1].trim();
      const tQ = toMatch[2].trim();
      routeQuickHtml = `
        <div class="result-item" data-jump-from="${escapeHtml(fQ)}" data-jump-to="${escapeHtml(tQ)}">
          <div class="item-top">
            <span class="item-code">ROUTE</span>
            <span class="badge green">Direct &amp; Connecting</span>
          </div>
          <div class="item-title">Find trains: ${escapeHtml(fQ)} → ${escapeHtml(tQ)}</div>
        </div>
      `;
    }

    const matches = [];
    for (const t of state.trains) {
      if (q) {
        const hay = `${t.train_no} ${t.train_name}`.toLowerCase();
        if (!hay.includes(q)) continue;
      }
      matches.push(t);
    }

    matches.sort((a, b) => (b.popularity || 0) - (a.popularity || 0));
    const slice = matches.slice(0, 40);

    if (slice.length === 0 && !routeQuickHtml) {
      dropdown.innerHTML = `<div class="empty-state" style="padding:20px;"><p>No trains match your search.</p></div>`;
      dropdown.classList.remove('hidden');
      return;
    }

    dropdown.innerHTML = routeQuickHtml + slice
      .map((t) => {
        const selected = state.selectedTrainNo === t.train_no ? 'selected' : '';
        const badges = [];
        if (t.train_type) badges.push(`<span class="badge blue">${escapeHtml(t.train_type)}</span>`);
        if (t.classes && t.classes.length) badges.push(`<span class="badge">${escapeHtml(t.classes.join(' · '))}</span>`);
        if (t.coach_position) badges.push(`<span class="badge green">${t.coach_position.coaches.length} Coaches</span>`);

        return `
          <div class="result-item ${selected}" data-train-no="${escapeHtml(t.train_no)}">
            <div class="item-top">
              <span class="item-code">${escapeHtml(t.train_no)}</span>
              ${t.speed_type ? `<span class="badge amber">${escapeHtml(t.speed_type)}</span>` : ''}
            </div>
            <div class="item-title">${escapeHtml(t.train_name)}</div>
            <div class="item-meta">${badges.join('')}</div>
          </div>
        `;
      })
      .join('');
    dropdown.classList.remove('hidden');
  }

  function getCoachClass(code) {
    const c = code.toUpperCase();
    if (c === 'L' || c === 'LPR' || c === 'EOG') return 'coach-loco';
    if (c.startsWith('SLR') || c === 'VP' || c === 'OCV' || c === 'DL1' || c === 'D') return 'coach-slr';
    if (c === 'GEN' || c === 'GS' || c === 'UR') return 'coach-gen';
    if (/^S\d+/.test(c) || c === 'SL') return 'coach-sl';
    if (/^B\d+/.test(c) || c === '3E' || c === 'M1' || c === 'M2') return 'coach-3ac';
    if (/^A\d+/.test(c) || c === '2A') return 'coach-2ac';
    if (/^H\d+/.test(c) || c === '1A' || c === 'HA1') return 'coach-1ac';
    if (c.startsWith('C') || c.startsWith('E') || c === 'CC' || c === 'EC') return 'coach-cc';
    if (c === 'PC') return 'coach-pc';
    return 'coach-slr';
  }

  function findMatchingLocalTrip(train) {
    if (!state.local) return null;
    const no = train.train_no.toLowerCase();
    for (const trip of state.local.trips) {
      const names = (trip.names || []).map((n) => n.name.toLowerCase());
      if (names.some((n) => n === no || n.startsWith(`${no} `) || n.includes(no))) {
        return trip;
      }
    }
    return null;
  }

  function renderTrainRouteSection(t) {
    const icRoute = state.intercityRoutes[t.train_no];
    if (icRoute && icRoute.stops && icRoute.stops.length) {
      const stops = icRoute.stops;
      const firstSt = stops[0];
      const lastSt = stops[stops.length - 1];
      const daysText = (icRoute.running_days && icRoute.running_days.length === 7)
        ? 'Daily (All 7 Days)'
        : (icRoute.running_days && icRoute.running_days.length)
          ? icRoute.running_days.join(' · ')
          : 'Check schedule';

      const timelineHtml = stops
        .map((st, idx) => {
          const isFirst = idx === 0;
          const isLast = idx === stops.length - 1;
          const isStop = isFirst || isLast || st.halt_mins > 0;
          const timeText = isFirst
            ? `Dep ${st.dep_time}`
            : isLast
              ? `Arr ${st.arr_time}`
              : (st.arr_time === st.dep_time ? st.arr_time : `${st.arr_time} – ${st.dep_time}`);
          const haltText = isFirst
            ? 'Origin'
            : isLast
              ? 'Destination'
              : (st.halt_mins > 0 ? `${st.halt_mins}m halt` : 'Passing (No Stop)');
          const pfBadge = st.platform ? ` • <span class="badge blue">PF ${escapeHtml(st.platform)}</span>` : '';

          return `
            <li class="timeline-stop ${isStop ? 'is-stop' : 'is-pass'}">
              <div class="stop-row">
                <span class="stop-name">${escapeHtml(st.station_name)} <span class="item-code">${escapeHtml(st.station_code)}</span></span>
                <span class="stop-time">${escapeHtml(timeText)}</span>
              </div>
              <div class="stop-sub">Stop #${st.seq} • Day ${st.day} • ${haltText} • ${st.distance_km.toFixed(1)} km${pfBadge}</div>
            </li>
          `;
        })
        .join('');

      return `
        <div class="route-summary-card">
          <div class="route-endpoints">
            <div class="route-ep-row">
              <span class="route-ep-name">From: ${escapeHtml(firstSt.station_name)} (${escapeHtml(firstSt.station_code)})</span>
              <span class="route-ep-time">${escapeHtml(firstSt.dep_time)}</span>
            </div>
            <div class="route-ep-row">
              <span class="route-ep-name">To: ${escapeHtml(lastSt.station_name)} (${escapeHtml(lastSt.station_code)})</span>
              <span class="route-ep-time">${escapeHtml(lastSt.arr_time)} · Day ${lastSt.day}</span>
            </div>
          </div>
          <div class="route-meta-row">
            <span>${escapeHtml(daysText)}</span>
            <span>${stops.length} Stops · ${lastSt.distance_km.toFixed(1)} km · ${formatDurationMins(calcSegmentDuration(firstSt, lastSt))}</span>
          </div>
        </div>
        <ul class="timeline">${timelineHtml}</ul>
      `;
    }

    const localTrip = findMatchingLocalTrip(t);
    if (localTrip) {
      const stops = state.local.stop_times_by_id[String(localTrip.stop_times_id)] || [];
      if (stops.length) {
        const firstSt = getLocalStationName(stops[0].station_id);
        const lastSt = getLocalStationName(stops[stops.length - 1].station_id);
        const totalDistKm = (stops[stops.length - 1].distance / 100).toFixed(1);
        const timelineHtml = stops
          .map((st) => {
            const arr = formatSecondsToHHMM(localTrip.start_time_seconds + st.arr_time_offset);
            const dep = formatSecondsToHHMM(localTrip.start_time_seconds + st.dep_time_offset);
            return `
              <li class="timeline-stop">
                <div class="stop-row">
                  <span class="stop-name">${escapeHtml(getLocalStationName(st.station_id))}</span>
                  <span class="stop-time">${arr}${arr !== dep ? ` – ${dep}` : ''}</span>
                </div>
                <div class="stop-sub">Stop #${st.stop_seq} • ${(st.distance / 100).toFixed(1)} km${st.is_stopping ? '' : ' (Non-stopping)'}</div>
              </li>
            `;
          })
          .join('');

        return `
          <div class="timeline-section">
            <div class="section-title-row">
              <h3>Full Route: ${escapeHtml(firstSt)} → ${escapeHtml(lastSt)}</h3>
              <span class="direction-pill">${stops.length} Stops · ${totalDistKm} km</span>
            </div>
            <ul class="timeline">${timelineHtml}</ul>
          </div>
        `;
      }
    }

    return `
      <div class="timeline-section">
        <h3>Route &amp; Schedule</h3>
        <div class="live-banner not-running">
          <div>
            <strong>Intercity Timetable Unavailable Offline:</strong>
            Detailed station-by-station stoppages for this intercity train are not included in the exported JSON dataset.
            ${t.line ? ` Assigned line: <strong>${escapeHtml(t.line)}</strong>.` : ''}
            You can check platform directions in <strong>Stations &amp; Platforms</strong> or browse full stop-by-stop routes in <strong>Local / Metro Live</strong>.
          </div>
        </div>
      </div>
    `;
  }

  function initRouteMap(containerId, stripId, fitBtnId, mapStops, options = {}) {
    destroyRouteMap(containerId);

    const validStops = mapStops.filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number' && (s.lat !== 0 || s.lng !== 0));
    const container = $(containerId);
    if (!container) return;

    if (typeof L === 'undefined') {
      container.innerHTML = `<div class="empty-state"><p>OpenStreetMap library (Leaflet) could not be loaded. Check your internet connection.</p></div>`;
      return;
    }
    if (!validStops.length) {
      container.innerHTML = `<div class="empty-state"><p>No GPS coordinates found for the stations on this route.</p></div>`;
      return;
    }

    const map = L.map(containerId, { zoomControl: true });
    state.routeMaps[containerId] = map;
    state.activeRouteMap = map;

    const TransparentInkLayer = L.GridLayer.extend({
      createTile(coords, done) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext('2d');

        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          ctx.drawImage(img, 0, 0);
          try {
            const imgData = ctx.getImageData(0, 0, size.x, size.y);
            const d = imgData.data;
            for (let i = 0; i < d.length; i += 4) {
              const r = d[i];
              const g = d[i + 1];
              const b = d[i + 2];
              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              const sat = Math.max(r, g, b) - Math.min(r, g, b);

              // Remove light land (#f2efe9) and colored sea/park fills (#aad3df, #c8facc)
              if (lum > 228 || (lum > 172 && sat > 22)) {
                d[i + 3] = 0;
              } else {
                // Keep borders, roads, railways, and text labels crisp dark ink
                d[i] = 15;
                d[i + 1] = 23;
                d[i + 2] = 42;
                d[i + 3] = Math.min(255, Math.max(90, Math.round((232 - lum) * 3.6)));
              }
            }
            ctx.putImageData(imgData, 0, 0);
          } catch (_) {
            // Fallback if CORS blocks pixel read
          }
          done(null, tile);
        };
        img.onerror = (err) => done(err, tile);
        img.src = `https://tile.openstreetmap.org/${coords.z}/${coords.x}/${coords.y}.png`;
        return tile;
      },
    });

    new TransparentInkLayer({
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors',
    }).addTo(map);

    const routeColor = options.routeColor || '#1d4ed8';
    const stopColor = options.routeColor || '#2563eb';
    const latLngs = validStops.map((s) => [s.lat, s.lng]);
    const poly = L.polyline(latLngs, { color: routeColor, weight: 4, opacity: 0.85 }).addTo(map);

    const markers = [];
    validStops.forEach((s, idx) => {
      const isFirst = idx === 0;
      const isLast = idx === validStops.length - 1;
      const color = isFirst ? '#16a34a' : isLast ? '#dc2626' : stopColor;

      const marker = L.circleMarker([s.lat, s.lng], {
        radius: isFirst || isLast ? 8 : (s.isStop === false ? 3.5 : 6),
        color: '#ffffff',
        weight: s.isStop === false ? 1 : 2,
        fillColor: color,
        fillOpacity: s.isStop === false ? 0.35 : 0.95,
      }).addTo(map);

      const pfHtml = s.platform ? `<div><strong>Train Platform:</strong> PF ${escapeHtml(s.platform)}</div>` : '';
      const stnObj = s.code ? state.stationByCode.get(s.code.toUpperCase()) : null;
      const allPfs = stnObj && stnObj.platform_directions && stnObj.platform_directions.length
        ? `<div style="margin-top:6px;font-size:11px;border-top:1px solid #e2e8f0;padding-top:4px;"><strong>Station Platforms (${stnObj.platform_directions.length}):</strong><br/>${stnObj.platform_directions
            .slice(0, 6)
            .map((p) => `PF ${escapeHtml(p.platform_number)}: ${escapeHtml(p.prev_station || '—')} → ${escapeHtml(p.next_station || '—')}`)
            .join('<br/>')}</div>`
        : '';

      marker.bindPopup(`
        <div style="min-width:190px;font-size:12.5px;">
          <div style="font-weight:700;font-size:13.5px;">${escapeHtml(s.name)} (${escapeHtml(s.code)})</div>
          <div style="color:#475569;margin:2px 0;">Stop #${s.seq} • ${escapeHtml(s.timeText || '')}</div>
          ${s.distanceText ? `<div style="color:#475569;">${escapeHtml(s.distanceText)}</div>` : ''}
          ${pfHtml}
          ${allPfs}
        </div>
      `);
      markers.push({ marker, s });
    });

    map._fitRouteFn = () => map.fitBounds(poly.getBounds(), { padding: [28, 28] });
    map._fitRouteFn();
    setTimeout(() => {
      map.invalidateSize();
      map._fitRouteFn();
    }, 80);

    const fitBtn = $(fitBtnId);
    if (fitBtn) {
      fitBtn.addEventListener('click', () => map._fitRouteFn());
    }

    const strip = $(stripId);
    if (strip) {
      strip.innerHTML = markers
        .map(
          ({ s }, idx) => `
            <button class="map-stn-chip" data-map-idx="${idx}">
              <strong>${escapeHtml(s.code)}</strong>${s.platform ? ` · PF ${escapeHtml(s.platform)}` : ''}
              <div class="stop-sub">${escapeHtml(s.name)}</div>
            </button>
          `
        )
        .join('');
      strip.querySelectorAll('[data-map-idx]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const item = markers[Number(btn.dataset.mapIdx)];
          if (!item) return;
          map.setView([item.s.lat, item.s.lng], 13, { animate: true });
          item.marker.openPopup();
        });
      });
    }
  }

  function wireDetailSubTabs(pane, prefix, onMapOpen) {
    pane.querySelectorAll('.detail-tab-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const target = btn.dataset.subtab;
        pane.querySelectorAll('.detail-tab-btn').forEach((b) => b.classList.toggle('active', b === btn));
        pane.querySelectorAll('.detail-tab-panel').forEach((p) => p.classList.toggle('active', p.id === `${prefix}-subtab-${target}`));
        if (pane.id) saveUiState({ [`subtab_${pane.id}`]: target });
        if (target === 'map') {
          onMapOpen();
        }
      });
    });
  }

  function showTrainDetail(trainNo, paneId = 'trainDetailPane') {
    state.selectedTrainNo = trainNo;
    if (paneId === 'trainDetailPane') saveUiState({ selectedTrainNo: trainNo });
    else if (paneId === 'ftDetailPane') saveUiState({ ftSelectedTrainNo: trainNo, ftSelectedConnIdx: null });
    const fab = $('floatingMapBtn');
    if (fab) fab.href = `atlas.html?train=${encodeURIComponent(trainNo)}`;
    const t = state.trains.find((x) => x.train_no === trainNo);
    if (!t) return;

    document.querySelectorAll('#ftResultsList .result-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.trainNo === trainNo);
    });

    const classPillsHtml = (t.classes && t.classes.length)
      ? t.classes.map((c) => `<span class="class-pill">${escapeHtml(CLASS_LABELS[c] || c)}</span>`).join('')
      : `<span class="stop-sub">Not specified</span>`;

    const kvItems = [
      { label: 'Train Type', val: t.train_type || 'Standard' },
      { label: 'Speed Category', val: t.speed_type || 'Standard' },
      { label: 'Service Type', val: t.city ? `Suburban (${t.city})` : 'Intercity' },
      { label: 'Total Coaches', val: t.num_cars ?? (t.coach_position ? t.coach_position.coaches.length : '—') },
    ];
    if (t.line) kvItems.push({ label: 'Line', val: t.line });
    if (t.ac_type) kvItems.push({ label: 'AC Type', val: t.ac_type });
    if (t.ladies_special) kvItems.push({ label: 'Ladies Special', val: t.ladies_special });

    const kvGridHtml = kvItems
      .map((item) => `<div class="kv-box"><div class="kv-label">${escapeHtml(item.label)}</div><div class="kv-val">${escapeHtml(item.val)}</div></div>`)
      .join('');

    const coachHtml = t.coach_position
      ? `
        <div class="coach-section">
          <div class="section-title-row">
            <h3>Coach Position &amp; Rake Layout (${escapeHtml(t.coach_position.rake_type || 'Standard Rake')})</h3>
            <span class="direction-pill">Engine Front →</span>
          </div>
          <div class="coach-strip">
            ${t.coach_position.coaches
              .map(
                (c, i) => `
                  <div class="coach-box ${getCoachClass(c)}" title="Position #${i + 1}: ${escapeHtml(c)}">
                    ${escapeHtml(c)}
                    <span class="coach-idx">#${i + 1}</span>
                  </div>
                `
              )
              .join('')}
          </div>
          <div class="coach-legend">
            <span class="legend-item"><span class="legend-swatch coach-loco"></span>Engine / EOG</span>
            <span class="legend-item"><span class="legend-swatch coach-gen"></span>General</span>
            <span class="legend-item"><span class="legend-swatch coach-sl"></span>Sleeper</span>
            <span class="legend-item"><span class="legend-swatch coach-3ac"></span>3AC / 3E</span>
            <span class="legend-item"><span class="legend-swatch coach-2ac"></span>2AC</span>
            <span class="legend-item"><span class="legend-swatch coach-1ac"></span>1AC</span>
            <span class="legend-item"><span class="legend-swatch coach-cc"></span>Chair Car</span>
            <span class="legend-item"><span class="legend-swatch coach-pc"></span>Pantry</span>
          </div>
        </div>
      `
      : `<div class="coach-section"><h3>Coach Position</h3><p class="stop-sub">No coach layout bundled in APK for this train.</p></div>`;

    // Build map stops from intercity route or local trip
    const icRoute = state.intercityRoutes[t.train_no];
    const localTrip = !icRoute ? findMatchingLocalTrip(t) : null;
    let mapStops = [];
    if (icRoute && icRoute.stops) {
      mapStops = icRoute.stops.map((st, idx) => {
        const stn = state.stationByCode.get((st.station_code || '').toUpperCase());
        const timeText = idx === 0
          ? `Dep ${st.dep_time}`
          : idx === icRoute.stops.length - 1
            ? `Arr ${st.arr_time}`
            : `${st.arr_time} – ${st.dep_time}`;
        return {
          seq: st.seq,
          code: st.station_code,
          name: st.station_name,
          lat: stn ? stn.lat : null,
          lng: stn ? stn.lng : null,
          platform: st.platform,
          isStop: idx === 0 || idx === icRoute.stops.length - 1 || st.halt_mins > 0,
          timeText: `${timeText} (Day ${st.day})`,
          distanceText: `${st.distance_km.toFixed(1)} km`,
        };
      });
    } else if (localTrip) {
      const lStops = state.local.stop_times_by_id[String(localTrip.stop_times_id)] || [];
      mapStops = lStops.map((st) => {
        const lStn = state.localStationMap.get(st.station_id);
        const nm = lStn && lStn.names && lStn.names.length ? lStn.names[0].name : (lStn ? lStn.code : `Stop ${st.stop_seq}`);
        return {
          seq: st.stop_seq,
          code: lStn ? lStn.code : '',
          name: nm,
          lat: lStn ? lStn.lat : null,
          lng: lStn ? lStn.lng : null,
          platform: null,
          timeText: formatSecondsToHHMM(localTrip.start_time_seconds + st.arr_time_offset),
          distanceText: `${(st.distance / 100).toFixed(1)} km`,
        };
      });
    }

    const allDays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const activeDays = new Set(icRoute && icRoute.running_days ? icRoute.running_days : []);
    const daysHtml = allDays
      .map((d) => `<span class="day-pill ${activeDays.has(d) ? 'active' : ''}">${d}</span>`)
      .join('');

    let journeySummaryHtml = '';
    if (icRoute && icRoute.stops && icRoute.stops.length) {
      const f = icRoute.stops[0];
      const l = icRoute.stops[icRoute.stops.length - 1];
      journeySummaryHtml = `
        <div class="info-panel-card">
          <h4>Journey &amp; Running Days</h4>
          <div class="route-endpoints" style="margin-bottom:10px;">
            <div class="route-ep-row">
              <span class="route-ep-name">Origin: ${escapeHtml(f.station_name)} (${escapeHtml(f.station_code)})</span>
              <span class="route-ep-time">${escapeHtml(f.dep_time)}</span>
            </div>
            <div class="route-ep-row">
              <span class="route-ep-name">Destination: ${escapeHtml(l.station_name)} (${escapeHtml(l.station_code)})</span>
              <span class="route-ep-time">${escapeHtml(l.arr_time)} · Day ${l.day}</span>
            </div>
          </div>
          <div style="font-size:12px;color:var(--muted);font-weight:600;margin-bottom:8px;">
            Journey Time: <strong>${formatDurationMins(calcSegmentDuration(f, l))}</strong> · ${icRoute.stops.length} Stops · ${l.distance_km.toFixed(1)} km
          </div>
          <div class="days-strip">${daysHtml}</div>
        </div>
      `;
    }

    let coachBreakdownHtml = '';
    if (t.coach_position && t.coach_position.coaches.length) {
      const counts = {};
      for (const c of t.coach_position.coaches) {
        const cls = getCoachClass(c);
        const labelMap = {
          'coach-loco': 'Engine / EOG',
          'coach-slr': 'Guard / Luggage',
          'coach-gen': 'General',
          'coach-sl': 'Sleeper',
          'coach-3ac': '3AC / 3E',
          'coach-2ac': '2AC',
          'coach-1ac': '1AC',
          'coach-cc': 'Chair Car',
          'coach-pc': 'Pantry',
        };
        const lbl = labelMap[cls] || 'Other';
        counts[lbl] = (counts[lbl] || 0) + 1;
      }
      coachBreakdownHtml = `
        <div class="info-panel-card">
          <h4>Coach Composition Breakdown (${t.coach_position.coaches.length} Total)</h4>
          <div class="breakdown-list">
            ${Object.entries(counts)
              .map(([lbl, cnt]) => `<span class="class-pill">${cnt} × ${escapeHtml(lbl)}</span>`)
              .join('')}
          </div>
        </div>
      `;
    }

    const extraInfoHtml = (journeySummaryHtml || coachBreakdownHtml)
      ? `<div class="info-extra-grid">${journeySummaryHtml}${coachBreakdownHtml}</div>`
      : '';

    const pane = $(paneId);
    const prefix = paneId;
    const isMainTrainTab = paneId === 'trainDetailPane';
    const prevTab = pane.querySelector('.detail-tab-btn.active')?.dataset.subtab || (isMainTrainTab ? 'map' : 'info');
    const startTab = (prevTab === 'map' || prevTab === 'info' || (prevTab === 'route' && !isMainTrainTab)) ? prevTab : (isMainTrainTab ? 'map' : 'info');

    if (isMainTrainTab) {
      const sideMeta = $('sideRouteMeta');
      const sideBody = $('trainSideRouteBody');
      if (sideMeta) sideMeta.textContent = mapStops.length ? `${mapStops.length} stops` : '—';
      if (sideBody) sideBody.innerHTML = renderTrainRouteSection(t);
    }

    pane.innerHTML = `
      <div class="detail-header">
        <div>
          <span class="item-code">${escapeHtml(t.train_no)}</span>
          <h2>${escapeHtml(t.train_name)}</h2>
        </div>
        <div class="detail-header-right">
          <div class="detail-actions">
            <span class="badge blue">${escapeHtml(t.train_type || 'Train')}</span>
            <a class="chip" href="atlas.html?train=${encodeURIComponent(t.train_no)}" target="_blank" rel="noopener">Open Atlas Map ↗</a>
            <button class="chip" id="${prefix}-copyTrainBtn">Copy Details</button>
          </div>
          <div class="detail-tabs" role="tablist">
            ${isMainTrainTab
              ? `<button class="detail-tab-btn ${startTab === 'map' ? 'active' : ''}" data-subtab="map" role="tab">1. Route on Map</button>
                 <button class="detail-tab-btn ${startTab === 'info' ? 'active' : ''}" data-subtab="info" role="tab">2. Train Info</button>`
              : `<button class="detail-tab-btn ${startTab === 'info' ? 'active' : ''}" data-subtab="info" role="tab">1. Train Info</button>
                 <button class="detail-tab-btn ${startTab === 'route' ? 'active' : ''}" data-subtab="route" role="tab">2. Route &amp; Stoppages (${mapStops.length})</button>
                 <button class="detail-tab-btn ${startTab === 'map' ? 'active' : ''}" data-subtab="map" role="tab">3. Route on Map</button>`}
          </div>
        </div>
      </div>

      <div id="${prefix}-subtab-info" class="detail-tab-panel ${startTab === 'info' ? 'active' : ''}">
        <div class="detail-grid">
          <div class="kv-box span-full">
            <div class="kv-label">Travel Classes</div>
            <div class="class-pills-row">${classPillsHtml}</div>
          </div>
          ${kvGridHtml}
        </div>
        ${coachHtml}
        ${extraInfoHtml}
      </div>

      ${isMainTrainTab ? '' : `<div id="${prefix}-subtab-route" class="detail-tab-panel ${startTab === 'route' ? 'active' : ''}">${renderTrainRouteSection(t)}</div>`}

      <div id="${prefix}-subtab-map" class="detail-tab-panel ${startTab === 'map' ? 'active' : ''}">
        <div class="map-toolbar">
          <div class="map-legend">
            <span><span class="map-dot origin"></span>Origin</span>
            <span><span class="map-dot stop"></span>Stop / Platform</span>
            <span><span class="map-dot dest"></span>Destination</span>
          </div>
          <div class="detail-actions">
            <a class="chip" href="atlas.html?train=${encodeURIComponent(t.train_no)}" target="_blank" rel="noopener">Open Full Atlas (New Tab) ↗</a>
            <button class="chip" id="${prefix}-fitTrainMapBtn">Fit Full Route</button>
          </div>
        </div>
        <div id="${prefix}-trainRouteMap" class="route-map-box"></div>
        <div id="${prefix}-trainMapStrip" class="map-station-strip"></div>
      </div>
    `;

    let mapInitialized = false;
    const openMapNow = () => {
      if (!mapInitialized) {
        mapInitialized = true;
        initRouteMap(`${prefix}-trainRouteMap`, `${prefix}-trainMapStrip`, `${prefix}-fitTrainMapBtn`, mapStops);
      } else {
        refreshRouteMap(`${prefix}-trainRouteMap`);
      }
    };
    wireDetailSubTabs(pane, prefix, openMapNow);
    if (startTab === 'map') openMapNow();

    $(`${prefix}-copyTrainBtn`).addEventListener('click', () => {
      const summary = `${t.train_no} - ${t.train_name} (${t.train_type || ''}) | Classes: ${(t.classes || []).join(', ') || 'N/A'}${
        t.coach_position ? ` | Coaches: ${t.coach_position.coaches.join('-')}` : ''
      }`;
      navigator.clipboard?.writeText(summary);
      $(`${prefix}-copyTrainBtn`).textContent = 'Copied!';
      setTimeout(() => { $(`${prefix}-copyTrainBtn`).textContent = 'Copy Details'; }, 1200);
    });
  }

  function showLocalTripInTrainPane(tripKey) {
    state.selectedTrainNo = `LOCAL:${tripKey}`;
    document.querySelectorAll('#trainResultsList .result-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.localTrip === tripKey);
    });
    const [id, calStr] = tripKey.split('|');
    const calId = Number(calStr);
    const trip = state.local.trips.find((t) => t.id === id && t.calendar_id === calId);
    if (!trip) return;

    const refSec = getReferenceSeconds();
    const status = getTripLiveStatus(trip, refSec);
    const line = state.localLineMap.get(trip.line_id);
    const stops = state.local.stop_times_by_id[String(trip.stop_times_id)] || [];
    const name = trip.names && trip.names.length ? trip.names[0].name : trip.id;
    const firstSt = stops[0] ? getLocalStationName(stops[0].station_id) : '';
    const lastSt = stops.length ? getLocalStationName(stops[stops.length - 1].station_id) : '';
    const totalDistKm = stops.length ? (stops[stops.length - 1].distance / 100).toFixed(1) : '0.0';

    const timelineHtml = stops
      .map((st, idx) => {
        const arr = formatSecondsToHHMM(trip.start_time_seconds + st.arr_time_offset);
        const dep = formatSecondsToHHMM(trip.start_time_seconds + st.dep_time_offset);
        let cls = '';
        let marker = '';
        if (status.running && status.atIndex !== undefined) {
          if (idx < status.atIndex) cls = 'passed';
          else if (idx === status.atIndex && !status.between) {
            cls = 'current';
            marker = `<div class="train-marker">🚆 Train is at this station</div>`;
          } else if (idx === status.atIndex && status.between) {
            cls = 'passed';
            marker = `<div class="train-marker">🚆 En route to next station</div>`;
          }
        }
        return `
          <li class="timeline-stop ${cls}">
            <div class="stop-row">
              <span class="stop-name">${escapeHtml(getLocalStationName(st.station_id))}</span>
              <span class="stop-time">${arr}${arr !== dep ? ` – ${dep}` : ''}</span>
            </div>
            <div class="stop-sub">Stop #${st.stop_seq} • ${(st.distance / 100).toFixed(1)} km${st.is_stopping ? '' : ' (Non-stopping)'}</div>
            ${marker}
          </li>
        `;
      })
      .join('');

    const mapStops = stops.map((st) => {
      const lStn = state.localStationMap.get(st.station_id);
      const nm = lStn && lStn.names && lStn.names.length ? lStn.names[0].name : (lStn ? lStn.code : `Stop ${st.stop_seq}`);
      return {
        seq: st.stop_seq,
        code: lStn ? lStn.code : '',
        name: nm,
        lat: lStn ? lStn.lat : null,
        lng: lStn ? lStn.lng : null,
        platform: null,
        timeText: formatSecondsToHHMM(trip.start_time_seconds + st.arr_time_offset),
        distanceText: `${(st.distance / 100).toFixed(1)} km`,
      };
    });

    $('trainDetailPane').innerHTML = `
      <div class="detail-header">
        <div>
          <span class="item-code">${formatSecondsToHHMM(trip.start_time_seconds)}</span>
          <h2>${escapeHtml(name)}</h2>
        </div>
        ${line ? `<span class="badge blue">${escapeHtml(line.name)}</span>` : ''}
      </div>

      <div class="detail-tabs" role="tablist">
        <button class="detail-tab-btn active" data-subtab="info" role="tab">1. Train Info</button>
        <button class="detail-tab-btn" data-subtab="route" role="tab">2. Route &amp; Stoppages (${stops.length})</button>
        <button class="detail-tab-btn" data-subtab="map" role="tab">3. Route on Map</button>
      </div>

      <div id="subtab-info" class="detail-tab-panel active">
        <div class="live-banner ${status.running ? '' : 'not-running'}">
          <div>
            ${status.running ? '<span class="pulse-dot"></span>' : ''}
            <strong>${status.running ? 'Estimated Live Position:' : 'Status:'}</strong>
            ${escapeHtml(status.label)}
          </div>
          <span>${escapeHtml(firstSt)} → ${escapeHtml(lastSt)}</span>
        </div>

        <div class="detail-grid">
          <div class="kv-box"><div class="kv-label">Line</div><div class="kv-val">${escapeHtml(line ? line.name : 'Metro / Local')}</div></div>
          <div class="kv-box"><div class="kv-label">Total Stops</div><div class="kv-val">${stops.length}</div></div>
          <div class="kv-box"><div class="kv-label">Route Distance</div><div class="kv-val">${totalDistKm} km</div></div>
          <div class="kv-box"><div class="kv-label">Departure</div><div class="kv-val">${formatSecondsToHHMM(trip.start_time_seconds)}</div></div>
        </div>
      </div>

      <div id="subtab-route" class="detail-tab-panel">
        <div class="timeline-section">
          <h3>All Stoppages (${stops.length})</h3>
          <ul class="timeline">${timelineHtml}</ul>
        </div>
      </div>

      <div id="subtab-map" class="detail-tab-panel">
        <div class="map-toolbar">
          <div class="map-legend">
            <span><span class="map-dot origin"></span>Origin</span>
            <span><span class="map-dot stop"></span>Stop / Platform</span>
            <span><span class="map-dot dest"></span>Destination</span>
          </div>
          <div class="detail-actions">
            <a class="chip" href="atlas.html?train=${encodeURIComponent(t.train_no)}" target="_blank" rel="noopener">Open Full Atlas (New Tab) ↗</a>
            <button class="chip" id="fitTrainMapBtn">Fit Full Route</button>
          </div>
        </div>
        <div id="trainRouteMap" class="route-map-box"></div>
        <div id="trainMapStrip" class="map-station-strip"></div>
      </div>
    `;

    let mapInitialized = false;
    wireDetailSubTabs(() => {
      if (!mapInitialized) {
        mapInitialized = true;
        initRouteMap('trainRouteMap', 'trainMapStrip', 'fitTrainMapBtn', mapStops);
      } else {
        refreshRouteMap('trainRouteMap');
      }
    });
  }

  $('navSearchDropdown').addEventListener('click', (e) => {
    const item = e.target.closest('.result-item');
    if (!item) return;
    if (item.dataset.jumpFrom && item.dataset.jumpTo) {
      $('navSearchDropdown').classList.add('hidden');
      $('ftFromInput').value = item.dataset.jumpFrom;
      $('ftToInput').value = item.dataset.jumpTo;
      switchTab('fromto');
      renderFromToResults();
      return;
    }
    if (item.dataset.trainNo) {
      $('navSearchDropdown').classList.add('hidden');
      switchTab('trains');
      showTrainDetail(item.dataset.trainNo, 'trainDetailPane');
    }
  });

  $('trainSearchInput').addEventListener('input', debounce(() => {
    renderNavDropdown(false);
  }));
  $('trainSearchInput').addEventListener('focus', () => {
    if ($('trainSearchInput').value.trim()) renderNavDropdown(false);
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.nav-search-wrap')) {
      $('navSearchDropdown').classList.add('hidden');
    }
  });
  $('clearTrainSearch').addEventListener('click', () => {
    $('trainSearchInput').value = '';
    $('navSearchDropdown').classList.add('hidden');
  });

  // ==================== FROM -> TO STATION SEARCH TAB ====================
  function populateAllStationDatalist() {
    // Replaced native datalist with custom downward Liquid Glass dropdowns
  }

  function wireStationAutocomplete(inputId, dropdownId) {
    const input = $(inputId);
    const dd = $(dropdownId);
    if (!input || !dd) return;

    const showMatches = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) {
        dd.classList.add('hidden');
        return;
      }
      const hits = [];
      for (const s of state.stations) {
        const hay = `${s.station_code} ${s.title} ${s.city || ''}`.toLowerCase();
        if (hay.includes(q)) {
          hits.push(s);
          if (hits.length >= 25) break;
        }
      }
      if (!hits.length) {
        dd.classList.add('hidden');
        return;
      }
      dd.innerHTML = hits
        .map(
          (s) => `
            <div class="station-ac-item" data-val="${escapeHtml(s.title)} (${escapeHtml(s.station_code)})">
              <span><strong>${escapeHtml(s.title)}</strong></span>
              <span class="item-code">${escapeHtml(s.station_code)}</span>
            </div>
          `
        )
        .join('');
      dd.classList.remove('hidden');
    };

    input.addEventListener('input', debounce(showMatches, 80));
    input.addEventListener('focus', () => { if (input.value.trim()) showMatches(); });
    dd.addEventListener('click', (e) => {
      const item = e.target.closest('.station-ac-item');
      if (!item) return;
      input.value = item.dataset.val;
      dd.classList.add('hidden');
      renderFromToResults();
    });
    document.addEventListener('click', (e) => {
      if (!e.target.closest(`#${inputId}`) && !e.target.closest(`#${dropdownId}`)) {
        dd.classList.add('hidden');
      }
    });
  }

  wireStationAutocomplete('ftFromInput', 'ftFromDropdown');
  wireStationAutocomplete('ftToInput', 'ftToDropdown');

  function resolveStationCodes(inputVal) {
    const q = inputVal.trim();
    if (!q) return null;
    const paren = q.match(/\(([A-Za-z0-9-]+)\)\s*$/);
    if (paren) return new Set([paren[1].toUpperCase()]);
    const upper = q.toUpperCase();
    if (state.stationByCode.has(upper)) return new Set([upper]);

    const lower = q.toLowerCase();
    const codes = new Set();
    for (const s of state.stations) {
      if (s.station_code.toLowerCase() === lower || s.title.toLowerCase().includes(lower)) {
        codes.add(s.station_code.toUpperCase());
        if (codes.size >= 15) break;
      }
    }
    return codes;
  }

  function timeStrToMins(hhmm) {
    const [h, m] = (hhmm || '00:00').split(':').map(Number);
    return (h || 0) * 60 + (m || 0);
  }

  function formatDurationMins(mins) {
    const safe = Math.max(0, Math.round(mins));
    const h = Math.floor(safe / 60);
    const m = safe % 60;
    return h > 0 ? `${h}h ${m}m` : `${m}m`;
  }

  function calcSegmentDuration(fromStop, toStop) {
    const depM = timeStrToMins(fromStop.dep_time || fromStop.arr_time);
    const arrM = timeStrToMins(toStop.arr_time || toStop.dep_time);
    const dayDiff = Math.max(0, (toStop.day || 1) - (fromStop.day || 1));
    let total = dayDiff * 1440 + (arrM - depM);
    if (total < 0) total += 1440;
    return total;
  }

  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  function getMatchingConnectionDays(days1Mask, leg1FromDay, leg1HubDay, arr1Min, days2Mask, leg2HubDay, dep2Min) {
    if (!days1Mask || !days2Mask) return [];
    const overnight = dep2Min < arr1Min ? 1 : 0;
    const boardingDays = [];
    for (let d1 = 0; d1 < 7; d1++) {
      if (!(days1Mask & (1 << d1))) continue;
      const hubArrWeekday = (d1 + (leg1HubDay - 1)) % 7;
      const hubDepWeekday = (hubArrWeekday + overnight) % 7;
      const d2 = (hubDepWeekday - (leg2HubDay - 1) + 70) % 7;
      if (days2Mask & (1 << d2)) {
        const boardWeekday = (d1 + (leg1FromDay - 1)) % 7;
        boardingDays.push(boardWeekday);
      }
    }
    return boardingDays;
  }

  function getSelectedJourneyWeekday() {
    const val = $('ftDateInput')?.value;
    if (!val) return null;
    const [y, m, d] = val.split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d).getDay(); // 0=Sun..6=Sat
  }

  function findConnectingTrains(fromCodes, toCodes, trainMap, selectedWeekday = null) {
    const hubMap = new Map(); // hubCode -> [{ train_no, fromStop, hubStop, arrMin, daysMask }]

    for (const [tno, route] of Object.entries(state.intercityRoutes)) {
      const stops = route.stops || [];
      let fromStop = null;
      let fromIdx = -1;
      const days1Mask = route.running_days_int || 127;

      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        const isStop = i === 0 || i === stops.length - 1 || st.halt_mins > 0;
        if (!isStop) continue;
        const c = (st.station_code || '').toUpperCase();

        if (fromIdx === -1 && fromCodes.has(c)) {
          if (selectedWeekday !== null) {
            const reqOriginDay = (selectedWeekday - (st.day - 1) + 70) % 7;
            if (!(days1Mask & (1 << reqOriginDay))) break;
          }
          fromIdx = i;
          fromStop = st;
        } else if (fromIdx !== -1 && !toCodes.has(c)) {
          let arr = hubMap.get(c);
          if (!arr) {
            arr = [];
            hubMap.set(c, arr);
          }
          if (arr.length < 60) {
            arr.push({
              train_no: tno,
              fromStop,
              hubStop: st,
              arrMin: timeStrToMins(st.arr_time),
              daysMask: days1Mask,
            });
          }
        }
      }
    }

    const rawConns = [];
    const seenPairs = new Set();

    for (const [tno2, route2] of Object.entries(state.intercityRoutes)) {
      const stops2 = route2.stops || [];
      let toIdx = -1;
      let toStop = null;

      for (let i = stops2.length - 1; i >= 0; i--) {
        const st = stops2[i];
        const isStop = i === 0 || i === stops2.length - 1 || st.halt_mins > 0;
        if (!isStop) continue;
        const c = (st.station_code || '').toUpperCase();
        if (toCodes.has(c)) {
          toIdx = i;
          toStop = st;
          break;
        }
      }
      if (toIdx <= 0 || !toStop) continue;

      const days2Mask = route2.running_days_int || 127;

      for (let i = 0; i < toIdx; i++) {
        const hub2 = stops2[i];
        const isStop = i === 0 || hub2.halt_mins > 0;
        if (!isStop) continue;
        const hubCode = (hub2.station_code || '').toUpperCase();
        const leg1List = hubMap.get(hubCode);
        if (!leg1List) continue;

        const dep2Min = timeStrToMins(hub2.dep_time);
        for (const leg1 of leg1List) {
          if (leg1.train_no === tno2) continue;
          const pairKey = `${leg1.train_no}|${tno2}`;
          if (seenPairs.has(pairKey)) continue;

          const layover = (dep2Min - leg1.arrMin + 1440) % 1440;
          if (layover < 30 || layover > 720) continue; // 30m to 12h transfer

          const boardingWeekdays = getMatchingConnectionDays(
            leg1.daysMask,
            leg1.fromStop.day,
            leg1.hubStop.day,
            leg1.arrMin,
            days2Mask,
            hub2.day,
            dep2Min
          );
          if (!boardingWeekdays.length) continue;

          if (selectedWeekday !== null && !boardingWeekdays.includes(selectedWeekday)) continue;

          seenPairs.add(pairKey);
          const t1 = trainMap.get(leg1.train_no);
          const t2 = trainMap.get(tno2);
          const dist1 = Math.max(0, leg1.hubStop.distance_km - leg1.fromStop.distance_km);
          const dist2 = Math.max(0, toStop.distance_km - hub2.distance_km);

          rawConns.push({
            hubCode,
            hubName: hub2.station_name,
            layoverMins: layover,
            matchedDays: boardingWeekdays.map((d) => DAY_NAMES[d]),
            boardingWeekdays,
            totalDist: dist1 + dist2,
            leg1: {
              train_no: leg1.train_no,
              train_name: t1 ? t1.train_name : leg1.train_no,
              train_type: t1 ? t1.train_type : '',
              fromStop: leg1.fromStop,
              toStop: leg1.hubStop,
              dist: dist1,
            },
            leg2: {
              train_no: tno2,
              train_name: t2 ? t2.train_name : tno2,
              train_type: t2 ? t2.train_type : '',
              fromStop: hub2,
              toStop,
              dist: dist2,
            },
          });
          if (rawConns.length >= 200) break;
        }
        if (rawConns.length >= 200) break;
      }
      if (rawConns.length >= 200) break;
    }

    rawConns.sort((a, b) => (a.totalDist + a.layoverMins * 0.5) - (b.totalDist + b.layoverMins * 0.5));
    return rawConns.slice(0, 20);
  }

  function findTwoTransferConnections(fromCodes, toCodes, trainMap, selectedWeekday = null) {
    // Meet-in-the-middle: Leg1 (From -> Hub1) + Leg2 (Hub1 -> Hub2) + Leg3 (Hub2 -> To)
    const hub1Map = new Map();
    const hub2Map = new Map();

    for (const [tno, route] of Object.entries(state.intercityRoutes)) {
      const stops = route.stops || [];
      const mask = route.running_days_int || 127;

      // Leg 1 candidates: From -> Hub1
      let fromStop = null;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (!fromStop && fromCodes.has(c)) {
          if (selectedWeekday !== null) {
            const reqOrigin = (selectedWeekday - (st.day - 1) + 70) % 7;
            if (!(mask & (1 << reqOrigin))) break;
          }
          fromStop = st;
        } else if (fromStop && !toCodes.has(c)) {
          let arr = hub1Map.get(c);
          if (!arr) { arr = []; hub1Map.set(c, arr); }
          if (arr.length < 10) arr.push({ train_no: tno, fromStop, hubStop: st, arrMin: timeStrToMins(st.arr_time), mask });
        }
      }

      // Leg 3 candidates: Hub2 -> To
      let toStop = null;
      let toIdx = -1;
      for (let i = stops.length - 1; i >= 0; i--) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (toCodes.has(c)) { toIdx = i; toStop = st; break; }
      }
      if (toIdx > 0 && toStop) {
        for (let i = 0; i < toIdx; i++) {
          const st = stops[i];
          if (!(i === 0 || st.halt_mins > 0)) continue;
          const c = (st.station_code || '').toUpperCase();
          if (fromCodes.has(c)) continue;
          let arr = hub2Map.get(c);
          if (!arr) { arr = []; hub2Map.set(c, arr); }
          if (arr.length < 10) arr.push({ train_no: tno, hubStop: st, toStop, depMin: timeStrToMins(st.dep_time), mask });
        }
      }
    }

    const results = [];
    const seen = new Set();

    for (const [tno2, route2] of Object.entries(state.intercityRoutes)) {
      const stops2 = route2.stops || [];
      const mask2 = route2.running_days_int || 127;
      const h1Hits = [];

      for (let i = 0; i < stops2.length; i++) {
        const st2 = stops2[i];
        if (!(i === 0 || i === stops2.length - 1 || st2.halt_mins > 0)) continue;
        const c2 = (st2.station_code || '').toUpperCase();
        if (hub1Map.has(c2) && i < stops2.length - 1) {
          h1Hits.push({ idx: i, st: st2, code: c2 });
        }
        if (h1Hits.length && hub2Map.has(c2)) {
          const leg3List = hub2Map.get(c2);
          const arr2Min = timeStrToMins(st2.arr_time);
          for (const h1 of h1Hits) {
            if (h1.idx >= i || h1.code === c2) continue;
            const leg1List = hub1Map.get(h1.code);
            const dep2Min = timeStrToMins(h1.st.dep_time);

            for (const leg1 of leg1List) {
              if (leg1.train_no === tno2) continue;
              const wait1 = (dep2Min - leg1.arrMin + 1440) % 1440;
              if (wait1 < 30 || wait1 > 600) continue;

              const wd12 = getMatchingConnectionDays(
                leg1.mask, leg1.fromStop.day, leg1.hubStop.day, leg1.arrMin,
                mask2, h1.st.day, dep2Min
              );
              if (!wd12.length) continue;

              for (const leg3 of leg3List) {
                if (leg3.train_no === tno2 || leg3.train_no === leg1.train_no) continue;
                const wait2 = (leg3.depMin - arr2Min + 1440) % 1440;
                if (wait2 < 30 || wait2 > 600) continue;

                // Validate day alignment from Leg 1 -> Leg 2 -> Leg 3
                const on2 = leg3.depMin < arr2Min ? 1 : 0;
                const validBoardDays = [];
                for (const bWd of wd12) {
                  if (selectedWeekday !== null && bWd !== selectedWeekday) continue;
                  const on1 = dep2Min < leg1.arrMin ? 1 : 0;
                  const h1ArrWd = (bWd + (leg1.hubStop.day - leg1.fromStop.day) + 70) % 7;
                  const l2DepWd = (h1ArrWd + on1) % 7;
                  const h2ArrWd = (l2DepWd + (st2.day - h1.st.day) + 70) % 7;
                  const l3DepWd = (h2ArrWd + on2) % 7;
                  const l3Orig = (l3DepWd - (leg3.hubStop.day - 1) + 70) % 7;
                  if (leg3.mask & (1 << l3Orig)) validBoardDays.push(bWd);
                }
                if (!validBoardDays.length) continue;

                const key = `${leg1.train_no}|${tno2}|${leg3.train_no}`;
                if (seen.has(key)) continue;
                seen.add(key);

                const t1 = trainMap.get(leg1.train_no);
                const t2 = trainMap.get(tno2);
                const t3 = trainMap.get(leg3.train_no);
                const d1 = Math.max(0, leg1.hubStop.distance_km - leg1.fromStop.distance_km);
                const d2 = Math.max(0, st2.distance_km - h1.st.distance_km);
                const d3 = Math.max(0, leg3.toStop.distance_km - leg3.hubStop.distance_km);

                results.push({
                  isMulti: true,
                  hubCode: h1.code,
                  hubName: h1.st.station_name,
                  hub2Code: c2,
                  hub2Name: st2.station_name,
                  layoverMins: wait1 + wait2,
                  wait1,
                  wait2,
                  matchedDays: validBoardDays.map((d) => DAY_NAMES[d]),
                  boardingWeekdays: validBoardDays,
                  totalDist: d1 + d2 + d3,
                  legs: [
                    { train_no: leg1.train_no, train_name: t1 ? t1.train_name : leg1.train_no, fromStop: leg1.fromStop, toStop: leg1.hubStop, dist: d1 },
                    { train_no: tno2, train_name: t2 ? t2.train_name : tno2, fromStop: h1.st, toStop: st2, dist: d2 },
                    { train_no: leg3.train_no, train_name: t3 ? t3.train_name : leg3.train_no, fromStop: leg3.hubStop, toStop: leg3.toStop, dist: d3 },
                  ],
                });
                if (results.length >= 60) break;
              }
              if (results.length >= 60) break;
            }
            if (results.length >= 60) break;
          }
        }
        if (results.length >= 60) break;
      }
      if (results.length >= 60) break;
    }

    results.sort((a, b) => (a.totalDist + a.layoverMins * 0.5) - (b.totalDist + b.layoverMins * 0.5));
    return results.slice(0, 12);
  }

  function getStationTrainIndex() {
    if (state.stationTrainIndex) return state.stationTrainIndex;
    const idxMap = new Map();
    for (const [tno, route] of Object.entries(state.intercityRoutes)) {
      const stops = route.stops || [];
      const mask = route.running_days_int || 127;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (!c) continue;
        let arr = idxMap.get(c);
        if (!arr) { arr = []; idxMap.set(c, arr); }
        arr.push({ tno, idx: i, st, mask, stops });
      }
    }
    state.stationTrainIndex = idxMap;
    return idxMap;
  }

  function findMultiHopConnections(fromCodes, toCodes, trainMap, selectedWeekday = null, targetLegs = 4) {
    if (targetLegs < 4) return [];
    const stIndex = getStationTrainIndex();
    const leg1ByHub = new Map();
    const lastLegByHub = new Map();

    for (const [tno, route] of Object.entries(state.intercityRoutes)) {
      const stops = route.stops || [];
      const mask = route.running_days_int || 127;

      let fromStop = null;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (!fromStop && fromCodes.has(c)) {
          if (selectedWeekday !== null) {
            const reqOrigin = (selectedWeekday - (st.day - 1) + 70) % 7;
            if (!(mask & (1 << reqOrigin))) break;
          }
          fromStop = st;
        } else if (fromStop && !toCodes.has(c)) {
          let arr = leg1ByHub.get(c);
          if (!arr) { arr = []; leg1ByHub.set(c, arr); }
          if (arr.length < 4) {
            arr.push({
              train_no: tno,
              fromStop,
              toStop: st,
              arrMin: timeStrToMins(st.arr_time),
              mask,
              dist: Math.max(0, st.distance_km - fromStop.distance_km),
            });
          }
        }
      }

      let toStop = null;
      let toIdx = -1;
      for (let i = stops.length - 1; i >= 0; i--) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (toCodes.has(c)) { toIdx = i; toStop = st; break; }
      }
      if (toIdx > 0 && toStop) {
        for (let i = 0; i < toIdx; i++) {
          const st = stops[i];
          if (!(i === 0 || st.halt_mins > 0)) continue;
          const c = (st.station_code || '').toUpperCase();
          if (fromCodes.has(c)) continue;
          let arr = lastLegByHub.get(c);
          if (!arr) { arr = []; lastLegByHub.set(c, arr); }
          if (arr.length < 4) {
            arr.push({
              train_no: tno,
              fromStop: st,
              toStop,
              depMin: timeStrToMins(st.dep_time),
              mask,
              dist: Math.max(0, toStop.distance_km - st.distance_km),
            });
          }
        }
      }
    }

    // Seed frontier with Leg 1 chains
    let frontier = [];
    for (const [hubCode, legs1] of leg1ByHub.entries()) {
      for (const l1 of legs1) {
        const validDays = [];
        for (let wd = 0; wd < 7; wd++) {
          if (selectedWeekday !== null && wd !== selectedWeekday) continue;
          const origWd = (wd - (l1.fromStop.day - 1) + 70) % 7;
          if (l1.mask & (1 << origWd)) validDays.push(wd);
        }
        if (!validDays.length) continue;
        frontier.push({
          legs: [l1],
          waits: [],
          hubs: [{ code: hubCode, name: l1.toStop.station_name }],
          usedTrains: new Set([l1.train_no]),
          usedHubs: new Set([hubCode]),
          validDays,
          totalDist: l1.dist,
          totalWait: 0,
          curCode: hubCode,
          curArrMin: l1.arrMin,
        });
      }
    }
    frontier.sort((a, b) => a.totalDist - b.totalDist);
    frontier = frontier.slice(0, 120);

    const advanceChain = (chain, nextStopEntry, nextToStop, nextCode) => {
      if (chain.usedTrains.has(nextStopEntry.tno) || chain.usedHubs.has(nextCode)) return null;
      const depMin = timeStrToMins(nextStopEntry.st.dep_time);
      const wait = (depMin - chain.curArrMin + 1440) % 1440;
      if (wait < 30 || wait > 600) return null;

      const prevLeg = chain.legs[chain.legs.length - 1];
      const onPrev = depMin < chain.curArrMin ? 1 : 0;
      const nextValidDays = [];
      for (const bWd of chain.validDays) {
        let curWd = bWd;
        let ok = true;
        for (let i = 0; i < chain.legs.length; i++) {
          const lg = chain.legs[i];
          const span = (lg.toStop.day - lg.fromStop.day + 70) % 7;
          const arrWd = (curWd + span) % 7;
          if (i < chain.legs.length - 1) {
            const nDep = timeStrToMins(chain.legs[i + 1].fromStop.dep_time);
            const cArr = timeStrToMins(lg.toStop.arr_time);
            curWd = (arrWd + (nDep < cArr ? 1 : 0)) % 7;
          } else {
            curWd = (arrWd + onPrev) % 7;
          }
        }
        const nextOrigWd = (curWd - (nextStopEntry.st.day - 1) + 70) % 7;
        if (nextStopEntry.mask & (1 << nextOrigWd)) nextValidDays.push(bWd);
      }
      if (!nextValidDays.length) return null;

      const dist = Math.max(0, nextToStop.distance_km - nextStopEntry.st.distance_km);
      return {
        legs: [...chain.legs, { train_no: nextStopEntry.tno, fromStop: nextStopEntry.st, toStop: nextToStop, arrMin: timeStrToMins(nextToStop.arr_time), mask: nextStopEntry.mask, dist }],
        waits: [...chain.waits, wait],
        hubs: [...chain.hubs, { code: nextCode, name: nextToStop.station_name }],
        usedTrains: new Set([...chain.usedTrains, nextStopEntry.tno]),
        usedHubs: new Set([...chain.usedHubs, nextCode]),
        validDays: nextValidDays,
        totalDist: chain.totalDist + dist,
        totalWait: chain.totalWait + wait,
        curCode: nextCode,
        curArrMin: timeStrToMins(nextToStop.arr_time),
      };
    };

    // Expand intermediate hops: targetLegs - 2 hops
    const midHops = targetLegs - 2;
    for (let hop = 0; hop < midHops; hop++) {
      const nextFrontier = [];
      const isBeforeLast = hop === midHops - 1;
      for (const chain of frontier) {
        const candidates = stIndex.get(chain.curCode) || [];
        let pushedForChain = 0;
        for (const entry of candidates) {
          if (chain.usedTrains.has(entry.tno)) continue;
          const stops = entry.stops;
          for (let j = entry.idx + 1; j < stops.length; j++) {
            const st2 = stops[j];
            if (!(j === stops.length - 1 || st2.halt_mins > 0)) continue;
            const c2 = (st2.station_code || '').toUpperCase();
            if (!c2 || fromCodes.has(c2) || toCodes.has(c2) || chain.usedHubs.has(c2)) continue;
            if (isBeforeLast && !lastLegByHub.has(c2)) continue;
            const nextC = advanceChain(chain, entry, st2, c2);
            if (nextC) {
              nextFrontier.push(nextC);
              pushedForChain++;
              if (pushedForChain >= 4) break;
            }
          }
          if (pushedForChain >= 4 || nextFrontier.length >= 300) break;
        }
        if (nextFrontier.length >= 300) break;
      }
      nextFrontier.sort((a, b) => (a.totalDist + a.totalWait * 0.5) - (b.totalDist + b.totalWait * 0.5));
      frontier = nextFrontier.slice(0, 140);
      if (!frontier.length) return [];
    }

    // Match final leg (curCode -> To)
    const results = [];
    const seen = new Set();
    for (const chain of frontier) {
      const lastLegs = lastLegByHub.get(chain.curCode) || [];
      for (const lastL of lastLegs) {
        if (chain.usedTrains.has(lastL.train_no)) continue;
        const waitLast = (lastL.depMin - chain.curArrMin + 1440) % 1440;
        if (waitLast < 30 || waitLast > 600) continue;

        const onPrev = lastL.depMin < chain.curArrMin ? 1 : 0;
        const validBoardDays = [];
        for (const bWd of chain.validDays) {
          let curWd = bWd;
          for (let i = 0; i < chain.legs.length; i++) {
            const lg = chain.legs[i];
            const span = (lg.toStop.day - lg.fromStop.day + 70) % 7;
            const arrWd = (curWd + span) % 7;
            if (i < chain.legs.length - 1) {
              const nDep = timeStrToMins(chain.legs[i + 1].fromStop.dep_time);
              const cArr = timeStrToMins(lg.toStop.arr_time);
              curWd = (arrWd + (nDep < cArr ? 1 : 0)) % 7;
            } else {
              curWd = (arrWd + onPrev) % 7;
            }
          }
          const lastOrig = (curWd - (lastL.fromStop.day - 1) + 70) % 7;
          if (lastL.mask & (1 << lastOrig)) validBoardDays.push(bWd);
        }
        if (!validBoardDays.length) continue;

        const allLegs = [...chain.legs, lastL];
        const key = allLegs.map((l) => l.train_no).join('|');
        if (seen.has(key)) continue;
        seen.add(key);

        const waits = [...chain.waits, waitLast];
        const totalWait = chain.totalWait + waitLast;
        const totalDist = chain.totalDist + lastL.dist;

        results.push({
          isMulti: true,
          hubCode: chain.hubs[0].code,
          hubName: chain.hubs[0].name,
          hub2Code: chain.hubs[1]?.code || '',
          hub2Name: chain.hubs[1]?.name || '',
          hubs: chain.hubs,
          waits,
          layoverMins: totalWait,
          matchedDays: validBoardDays.map((d) => DAY_NAMES[d]),
          boardingWeekdays: validBoardDays,
          totalDist,
          legs: allLegs.map((l) => {
            const tr = trainMap.get(l.train_no);
            return {
              train_no: l.train_no,
              train_name: tr ? tr.train_name : l.train_no,
              fromStop: l.fromStop,
              toStop: l.toStop,
              dist: l.dist,
            };
          }),
        });
        if (results.length >= 40) break;
      }
      if (results.length >= 40) break;
    }

    results.sort((a, b) => (a.totalDist + a.layoverMins * 0.5) - (b.totalDist + b.layoverMins * 0.5));
    return results.slice(0, 10);
  }

  function getConnectionSegmentStops(trainNo, fromCode, toCode) {
    const r = state.intercityRoutes[trainNo];
    if (!r || !r.stops) return [];
    const f = fromCode.toUpperCase();
    const t = toCode.toUpperCase();
    let started = false;
    const seg = [];
    for (let i = 0; i < r.stops.length; i++) {
      const st = r.stops[i];
      const c = (st.station_code || '').toUpperCase();
      if (!started && c === f) started = true;
      if (started) {
        const stn = state.stationByCode.get(c);
        seg.push({
          ...st,
          lat: stn ? stn.lat : null,
          lng: stn ? stn.lng : null,
          isStop: i === 0 || i === r.stops.length - 1 || st.halt_mins > 0,
        });
        if (c === t) break;
      }
    }
    return seg;
  }

  function initConnectionMap(containerId, fitBtnId, conn) {
    destroyRouteMap(containerId);
    const container = $(containerId);
    if (!container || typeof L === 'undefined') return;

    const legs = conn.legs || [conn.leg1, conn.leg2];
    const legColors = ['#2563eb', '#7c3aed', '#0d9488', '#d97706', '#db2777'];
    const segPoints = legs.map((lg) =>
      getConnectionSegmentStops(lg.train_no, lg.fromStop.station_code, lg.toStop.station_code)
        .filter((s) => typeof s.lat === 'number' && typeof s.lng === 'number' && (s.lat !== 0 || s.lng !== 0))
    );

    if (segPoints.every((pts) => !pts.length)) {
      container.innerHTML = `<div class="empty-state"><p>No GPS coordinates found for this connection.</p></div>`;
      return;
    }

    const map = L.map(containerId, { zoomControl: true });
    state.routeMaps[containerId] = map;
    state.activeRouteMap = map;

    const TransparentInkLayer = L.GridLayer.extend({
      createTile(coords, done) {
        const tile = document.createElement('canvas');
        const size = this.getTileSize();
        tile.width = size.x;
        tile.height = size.y;
        const ctx = tile.getContext('2d');
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.onload = () => {
          ctx.drawImage(img, 0, 0);
          try {
            const imgData = ctx.getImageData(0, 0, size.x, size.y);
            const d = imgData.data;
            for (let i = 0; i < d.length; i += 4) {
              const r = d[i], g = d[i + 1], b = d[i + 2];
              const lum = 0.299 * r + 0.587 * g + 0.114 * b;
              const sat = Math.max(r, g, b) - Math.min(r, g, b);
              if (lum > 228 || (lum > 172 && sat > 22)) {
                d[i + 3] = 0;
              } else {
                d[i] = 15; d[i + 1] = 23; d[i + 2] = 42;
                d[i + 3] = Math.min(255, Math.max(90, Math.round((232 - lum) * 3.6)));
              }
            }
            ctx.putImageData(imgData, 0, 0);
          } catch (_) {}
          done(null, tile);
        };
        img.onerror = (err) => done(err, tile);
        img.src = `https://tile.openstreetmap.org/${coords.z}/${coords.x}/${coords.y}.png`;
        return tile;
      },
    });
    new TransparentInkLayer({ maxZoom: 19, attribution: '&copy; OpenStreetMap contributors' }).addTo(map);

    const allBounds = [];
    segPoints.forEach((pts, li) => {
      const lg = legs[li];
      const col = legColors[li % legColors.length];
      if (pts.length >= 2) {
        const ll = pts.map((p) => [p.lat, p.lng]);
        const lineTip = `<strong>Leg ${li + 1}: ${escapeHtml(lg.train_no)} ${escapeHtml(lg.train_name)}</strong><br/>${escapeHtml(lg.fromStop.station_name)} (${escapeHtml(lg.fromStop.station_code)}) ${escapeHtml(lg.fromStop.dep_time)} → ${escapeHtml(lg.toStop.station_name)} (${escapeHtml(lg.toStop.station_code)}) ${escapeHtml(lg.toStop.arr_time)} · ${lg.dist.toFixed(1)} km`;
        L.polyline(ll, { color: col, weight: 4.5, opacity: 0.9, dashArray: li > 0 ? '8, 6' : null })
          .bindTooltip(lineTip, { sticky: true })
          .addTo(map);
        allBounds.push(...ll);
      }
      pts.slice(1, -1).forEach((s) => {
        const stopTip = `<strong>${escapeHtml(s.station_name)} (${escapeHtml(s.station_code)})</strong><br/>Leg ${li + 1} (${escapeHtml(lg.train_no)}): ${escapeHtml(s.arr_time)} – ${escapeHtml(s.dep_time)}${s.platform ? ` · PF ${escapeHtml(s.platform)}` : ''}`;
        L.circleMarker([s.lat, s.lng], {
          radius: s.isStop ? 4.5 : 2.5,
          color: '#fff',
          weight: 1,
          fillColor: col,
          fillOpacity: s.isStop ? 0.9 : 0.35,
        }).bindTooltip(stopTip, { direction: 'top' }).bindPopup(stopTip).addTo(map);
      });
    });

    // Origin marker
    const firstPts = segPoints[0];
    if (firstPts && firstPts.length) {
      const o = firstPts[0];
      const origTip = `<strong>Origin: ${escapeHtml(o.station_name)} (${escapeHtml(o.station_code)})</strong><br/>Leg 1 (${escapeHtml(legs[0].train_no)}): Dep ${escapeHtml(legs[0].fromStop.dep_time)}`;
      L.circleMarker([o.lat, o.lng], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#16a34a', fillOpacity: 1 })
        .bindTooltip(origTip, { direction: 'top' })
        .bindPopup(origTip)
        .addTo(map);
    }

    // Destination marker
    const lastPts = segPoints[segPoints.length - 1];
    if (lastPts && lastPts.length) {
      const d = lastPts[lastPts.length - 1];
      const destTip = `<strong>Destination: ${escapeHtml(d.station_name)} (${escapeHtml(d.station_code)})</strong><br/>Leg ${legs.length} (${escapeHtml(legs[legs.length - 1].train_no)}): Arr ${escapeHtml(legs[legs.length - 1].toStop.arr_time)}`;
      L.circleMarker([d.lat, d.lng], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#dc2626', fillOpacity: 1 })
        .bindTooltip(destTip, { direction: 'top' })
        .bindPopup(destTip)
        .addTo(map);
    }

    // Highlighted Train-Change Hub Markers
    for (let li = 0; li < legs.length - 1; li++) {
      const hCode = legs[li].toStop.station_code;
      const hName = legs[li].toStop.station_name;
      const waitM = conn.waits ? conn.waits[li] : (legs.length === 2 ? conn.layoverMins : (li === 0 ? conn.wait1 : conn.wait2));
      const hubStn = state.stationByCode.get(hCode.toUpperCase());
      if (hubStn && typeof hubStn.lat === 'number' && typeof hubStn.lng === 'number') {
        L.circleMarker([hubStn.lat, hubStn.lng], { radius: 14, color: '#f59e0b', weight: 3, fillColor: '#fbbf24', fillOpacity: 0.3 }).addTo(map);
        L.circleMarker([hubStn.lat, hubStn.lng], { radius: 8, color: '#ffffff', weight: 2.5, fillColor: '#f59e0b', fillOpacity: 1 })
          .bindTooltip(`Change #${li + 1}: ${hName} (${hCode}) · Wait ${formatDurationMins(waitM)}`, { permanent: true, direction: 'top', offset: [0, -10] })
          .bindPopup(`<strong>Change Train Here</strong><br/>${escapeHtml(hName)} (${escapeHtml(hCode)})<br/>Arr: ${escapeHtml(legs[li].toStop.arr_time)} | Dep: ${escapeHtml(legs[li + 1].fromStop.dep_time)}<br/>Wait: <strong>${formatDurationMins(waitM)}</strong>`)
          .addTo(map);
      }
    }

    if (allBounds.length) {
      const bounds = L.latLngBounds(allBounds);
      map._fitRouteFn = () => map.fitBounds(bounds, { padding: [36, 36] });
      map._fitRouteFn();
      setTimeout(() => {
        map.invalidateSize();
        map._fitRouteFn();
      }, 80);
      const fitBtn = $(fitBtnId);
      if (fitBtn) fitBtn.addEventListener('click', () => map._fitRouteFn());
    }
  }

  function showConnectionDetail(connIdx) {
    const conn = state.ftConnections[connIdx];
    if (!conn) return;
    saveUiState({ ftSelectedConnIdx: connIdx, ftSelectedTrainNo: null });
    document.querySelectorAll('#ftResultsList .result-item').forEach((el) => {
      el.classList.toggle('selected', Number(el.dataset.connIdx) === connIdx);
    });

    const legs = conn.legs || [conn.leg1, conn.leg2];
    const totalLegMins = legs.reduce((acc, lg) => acc + calcSegmentDuration(lg.fromStop, lg.toStop), 0);
    const totalJourneyMins = totalLegMins + (conn.layoverMins || 0);
    const fromName = legs[0].fromStop.station_name;
    const fromCode = legs[0].fromStop.station_code;
    const toName = legs[legs.length - 1].toStop.station_name;
    const toCode = legs[legs.length - 1].toStop.station_code;
    const transferCount = legs.length - 1;

    const selectedWd = getSelectedJourneyWeekday();
    let curWd = selectedWd !== null ? selectedWd : conn.boardingWeekdays[0];
    const legCardsHtml = legs.map((lg, li) => {
      const depWd = DAY_NAMES[curWd];
      const spanDays = (lg.toStop.day - lg.fromStop.day + 70) % 7;
      const arrWdIdx = (curWd + spanDays) % 7;
      const arrWd = DAY_NAMES[arrWdIdx];
      if (li < legs.length - 1) {
        const nextDepMin = timeStrToMins(legs[li + 1].fromStop.dep_time);
        const curArrMin = timeStrToMins(lg.toStop.arr_time);
        curWd = (arrWdIdx + (nextDepMin < curArrMin ? 1 : 0)) % 7;
      }
      return `
        <div class="info-panel-card">
          <h4>Leg ${li + 1} · ${escapeHtml(lg.train_no)} ${escapeHtml(lg.train_name)}</h4>
          <p class="stop-sub" style="margin:4px 0 10px;">
            Dep <strong>${escapeHtml(lg.fromStop.station_name)} (${escapeHtml(lg.fromStop.station_code)})</strong> at <strong>${escapeHtml(lg.fromStop.dep_time)} (${depWd}, Day ${lg.fromStop.day})</strong>${lg.fromStop.platform ? ` (PF ${escapeHtml(lg.fromStop.platform)})` : ''}
            → Arr <strong>${escapeHtml(lg.toStop.station_name)} (${escapeHtml(lg.toStop.station_code)})</strong> at <strong>${escapeHtml(lg.toStop.arr_time)} (${arrWd}, Day ${lg.toStop.day})</strong>${lg.toStop.platform ? ` (PF ${escapeHtml(lg.toStop.platform)})` : ''}
            · ${lg.dist.toFixed(1)} km · ${formatDurationMins(calcSegmentDuration(lg.fromStop, lg.toStop))}
          </p>
          <button class="chip" data-open-leg="${escapeHtml(lg.train_no)}">View Full Route &amp; Map →</button>
        </div>
      `;
    }).join('');

    const hubSummary = legs.slice(0, -1).map((lg) => `${lg.toStop.station_name} (${lg.toStop.station_code})`).join(' & ');
    const routeChain = [
      `${fromName} (${fromCode})`,
      ...legs.slice(0, -1).map((lg) => `${lg.toStop.station_name} (${lg.toStop.station_code})`),
      `${toName} (${toCode})`,
    ].join(' → ');

    const pane = $('ftDetailPane');
    const prefix = 'ftConn';
    const prevTab = pane.querySelector('.detail-tab-btn.active')?.dataset.subtab || 'info';
    const startTab = prevTab === 'map' ? 'map' : 'info';

    pane.innerHTML = `
      <div class="detail-header">
        <div>
          <span class="item-code">${transferCount} TRANSFER${transferCount > 1 ? 'S' : ''} VIA ${escapeHtml(hubSummary)}</span>
          <h2>${escapeHtml(routeChain)}</h2>
        </div>
        <div class="detail-header-right" style="flex-direction:row;align-items:center;flex-wrap:wrap;">
          <span class="badge amber">Total Wait: ${formatDurationMins(conn.layoverMins)}</span>
          <div class="detail-tabs" role="tablist">
            <button class="detail-tab-btn ${startTab === 'info' ? 'active' : ''}" data-subtab="info" role="tab">1. Connection Info</button>
            <button class="detail-tab-btn ${startTab === 'map' ? 'active' : ''}" data-subtab="map" role="tab">2. Route on Map</button>
          </div>
        </div>
      </div>

      <div id="${prefix}-subtab-info" class="detail-tab-panel ${startTab === 'info' ? 'active' : ''}">
        <div class="detail-grid" style="grid-template-columns: repeat(4, minmax(0, 1fr));">
          <div class="kv-box"><div class="kv-label">Departure</div><div class="kv-val">${escapeHtml(fromName)} (${escapeHtml(fromCode)}) · ${escapeHtml(legs[0].fromStop.dep_time)}</div></div>
          <div class="kv-box"><div class="kv-label">Change Train At</div><div class="kv-val">${escapeHtml(hubSummary)}</div></div>
          <div class="kv-box"><div class="kv-label">Boarding Days</div><div class="kv-val">${escapeHtml(conn.matchedDays.length === 7 ? 'Daily' : conn.matchedDays.join(' · '))}</div></div>
          <div class="kv-box"><div class="kv-label">Total Journey</div><div class="kv-val">${formatDurationMins(totalJourneyMins)} · ${conn.totalDist.toFixed(1)} km</div></div>
        </div>

        <div class="info-extra-grid">${legCardsHtml}</div>
      </div>

      <div id="${prefix}-subtab-map" class="detail-tab-panel ${startTab === 'map' ? 'active' : ''}">
        <div class="map-toolbar">
          <div class="map-legend">
            <span><span class="map-dot origin"></span>Origin (${escapeHtml(fromCode)})</span>
            <span><span class="map-dot" style="background:#2563eb;"></span>Leg 1</span>
            <span><span class="map-dot" style="background:#f59e0b;"></span>Change Hub</span>
            <span><span class="map-dot" style="background:#7c3aed;"></span>Leg 2</span>
            ${legs.length > 2 ? `<span><span class="map-dot" style="background:#0d9488;"></span>Leg 3</span>` : ''}
            ${legs.length > 3 ? `<span><span class="map-dot" style="background:#d97706;"></span>Leg 4</span>` : ''}
            ${legs.length > 4 ? `<span><span class="map-dot" style="background:#db2777;"></span>Leg 5</span>` : ''}
            <span><span class="map-dot dest"></span>Destination (${escapeHtml(toCode)})</span>
          </div>
          <button class="chip" id="fitConnMapBtn">Fit Connection Route</button>
        </div>
        <div id="ftConnectionMap" class="route-map-box"></div>
      </div>
    `;

    pane.querySelectorAll('[data-open-leg]').forEach((btn) => {
      btn.addEventListener('click', () => showTrainDetail(btn.dataset.openLeg, 'ftDetailPane'));
    });

    let connMapInit = false;
    const openConnMapNow = () => {
      if (!connMapInit) {
        connMapInit = true;
        initConnectionMap('ftConnectionMap', 'fitConnMapBtn', conn);
      } else {
        refreshRouteMap('ftConnectionMap');
      }
    };
    wireDetailSubTabs(pane, prefix, openConnMapNow);
    if (startTab === 'map') openConnMapNow();
  }

  function renderFromToResults() {
    const fromCodes = resolveStationCodes($('ftFromInput').value);
    const toCodes = resolveStationCodes($('ftToInput').value);
    saveUiState({
      ftFrom: $('ftFromInput').value,
      ftTo: $('ftToInput').value,
      ftDate: $('ftDateInput').value,
      ftMaxTrains: $('ftMaxTrains')?.value || '3',
    });
    const listEl = $('ftResultsList');

    if (!fromCodes || !toCodes || !fromCodes.size || !toCodes.size) {
      $('ftResultCount').textContent = 'Enter From & To stations';
      listEl.innerHTML = `<div class="empty-state"><p>Enter both From and To stations (e.g. NDLS to BPL, MMCT to NDLS) to find direct &amp; connecting trains.</p></div>`;
      return;
    }

    const trainMap = new Map(state.trains.map((t) => [t.train_no, t]));
    const selectedWeekday = getSelectedJourneyWeekday();
    const matches = [];

    for (const [tno, route] of Object.entries(state.intercityRoutes)) {
      const stops = route.stops || [];
      let fromStop = null;
      let fromIdx = -1;
      let toStop = null;

      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        const isStop = i === 0 || i === stops.length - 1 || st.halt_mins > 0;
        if (!isStop) continue;
        const c = (st.station_code || '').toUpperCase();
        if (fromIdx === -1 && fromCodes.has(c)) {
          fromIdx = i;
          fromStop = st;
        } else if (fromIdx !== -1 && toCodes.has(c)) {
          toStop = st;
          break;
        }
      }

      if (fromStop && toStop) {
        if (selectedWeekday !== null) {
          const daysMask = route.running_days_int || 127;
          const originWeekday = (selectedWeekday - (fromStop.day - 1) + 70) % 7;
          if (!(daysMask & (1 << originWeekday))) continue;
        }
        const t = trainMap.get(tno);
        matches.push({
          train_no: tno,
          train_name: t ? t.train_name : tno,
          train_type: t ? t.train_type : '',
          classes: t ? (t.classes || []) : [],
          fromStop,
          toStop,
          dist: Math.max(0, toStop.distance_km - fromStop.distance_km),
          days: route.running_days || [],
        });
      }
    }

    matches.sort((a, b) => a.fromStop.dep_time.localeCompare(b.fromStop.dep_time));
    const maxTrains = Number($('ftMaxTrains')?.value || 3);
    const connections1 = findConnectingTrains(fromCodes, toCodes, trainMap, selectedWeekday);
    const connections2 = findTwoTransferConnections(fromCodes, toCodes, trainMap, selectedWeekday);
    const connections3 = maxTrains >= 4 ? findMultiHopConnections(fromCodes, toCodes, trainMap, selectedWeekday, 4) : [];
    const connections4 = maxTrains >= 5 ? findMultiHopConnections(fromCodes, toCodes, trainMap, selectedWeekday, 5) : [];
    state.ftConnections = [...connections1, ...connections2, ...connections3, ...connections4];

    const dayLabel = selectedWeekday !== null ? ` (${DAY_NAMES[selectedWeekday]})` : '';
    $('ftResultCount').textContent = `${matches.length} direct · ${state.ftConnections.length} connecting${dayLabel}`;

    const slice = matches.slice(0, MAX_RENDER);
    if (!slice.length && !state.ftConnections.length) {
      listEl.innerHTML = `<div class="empty-state"><p>No direct or connecting trains found between those stations.</p></div>`;
      return;
    }

    const directHtml = slice
      .map((m) => {
        const selected = state.selectedTrainNo === m.train_no ? 'selected' : '';
        return `
          <div class="result-item ${selected}" data-train-no="${escapeHtml(m.train_no)}">
            <div class="item-top">
              <span class="item-code">${escapeHtml(m.train_no)}</span>
              <span class="badge blue">${escapeHtml(m.fromStop.dep_time)} → ${escapeHtml(m.toStop.arr_time)}</span>
            </div>
            <div class="item-title">${escapeHtml(m.train_name)}</div>
            <div class="stop-sub">
              ${escapeHtml(m.fromStop.station_code)}${m.fromStop.platform ? ` (PF ${escapeHtml(m.fromStop.platform)})` : ''}
              →
              ${escapeHtml(m.toStop.station_code)}${m.toStop.platform ? ` (PF ${escapeHtml(m.toStop.platform)})` : ''}
              • ${m.dist.toFixed(1)} km · ${formatDurationMins(calcSegmentDuration(m.fromStop, m.toStop))}
            </div>
            <div class="item-meta">
              <span class="badge green">Direct</span>
              ${m.train_type ? `<span class="badge">${escapeHtml(m.train_type)}</span>` : ''}
              ${m.classes.length ? `<span class="badge">${escapeHtml(m.classes.join(' · '))}</span>` : ''}
            </div>
          </div>
        `;
      })
      .join('');

    const connHeader = connections1.length
      ? `<div class="pane-header" style="border-top:1px solid rgba(255,255,255,0.5);"><span>Connecting Trains (1 Change)</span><span class="hint">${connections1.length} options</span></div>`
      : '';

    const connHtml = connections1
      .map((c, idx) => `
        <div class="result-item" data-conn-idx="${idx}">
          <div class="item-top">
            <span class="item-code">${escapeHtml(c.leg1.train_no)} → ${escapeHtml(c.leg2.train_no)}</span>
            <span class="badge amber">Wait ${formatDurationMins(c.layoverMins)}</span>
          </div>
          <div class="item-title">Change at ${escapeHtml(c.hubName)} (${escapeHtml(c.hubCode)})</div>
          <div class="stop-sub">
            ${escapeHtml(c.leg1.fromStop.station_code)} (${escapeHtml(c.leg1.fromStop.dep_time)}) → ${escapeHtml(c.hubCode)} (${escapeHtml(c.leg1.toStop.arr_time)} / ${escapeHtml(c.leg2.fromStop.dep_time)}) → ${escapeHtml(c.leg2.toStop.station_code)} (${escapeHtml(c.leg2.toStop.arr_time)})
          </div>
          <div class="item-meta">
            <span class="badge purple">1 Change</span>
            <span class="badge green">${escapeHtml(c.matchedDays.length === 7 ? 'Daily' : c.matchedDays.join('·'))}</span>
            <span class="badge">${formatDurationMins(calcSegmentDuration(c.leg1.fromStop, c.leg1.toStop) + calcSegmentDuration(c.leg2.fromStop, c.leg2.toStop) + c.layoverMins)} · ${c.totalDist.toFixed(1)} km</span>
          </div>
        </div>
      `)
      .join('');

    const conn2Offset = connections1.length;
    const conn2Header = connections2.length
      ? `<div class="pane-header" style="border-top:1px solid rgba(255,255,255,0.5);"><span>Multi-Leg Connections (2 Changes · 3 Trains)</span><span class="hint">${connections2.length} options</span></div>`
      : '';

    const conn2Html = connections2
      .map((c, i) => `
        <div class="result-item" data-conn-idx="${conn2Offset + i}">
          <div class="item-top">
            <span class="item-code">${escapeHtml(c.legs[0].train_no)} → ${escapeHtml(c.legs[1].train_no)} → ${escapeHtml(c.legs[2].train_no)}</span>
            <span class="badge amber">Wait ${formatDurationMins(c.layoverMins)}</span>
          </div>
          <div class="item-title">Via ${escapeHtml(c.hubName)} (${escapeHtml(c.hubCode)}) &amp; ${escapeHtml(c.hub2Name)} (${escapeHtml(c.hub2Code)})</div>
          <div class="stop-sub">
            ${escapeHtml(c.legs[0].fromStop.station_code)} (${escapeHtml(c.legs[0].fromStop.dep_time)}) → ${escapeHtml(c.hubCode)} → ${escapeHtml(c.hub2Code)} → ${escapeHtml(c.legs[2].toStop.station_code)} (${escapeHtml(c.legs[2].toStop.arr_time)})
          </div>
          <div class="item-meta">
            <span class="badge purple">2 Changes</span>
            <span class="badge green">${escapeHtml(c.matchedDays.length === 7 ? 'Daily' : c.matchedDays.join('·'))}</span>
            <span class="badge">${formatDurationMins(c.legs.reduce((a, l) => a + calcSegmentDuration(l.fromStop, l.toStop), 0) + c.layoverMins)} · ${c.totalDist.toFixed(1)} km</span>
          </div>
        </div>
      `)
      .join('');

    const renderExtraMultiSection = (list, offset, trainCount) => {
      if (!list.length) return '';
      const changes = trainCount - 1;
      const hdr = `<div class="pane-header" style="border-top:1px solid rgba(255,255,255,0.5);"><span>Multi-Leg Connections (${changes} Changes · ${trainCount} Trains)</span><span class="hint">${list.length} options</span></div>`;
      const cards = list.map((c, i) => {
        const trainChain = c.legs.map((l) => escapeHtml(l.train_no)).join(' → ');
        const hubNames = (c.hubs || []).map((h) => `${escapeHtml(h.name)} (${escapeHtml(h.code)})`).join(' → ');
        const hubCodes = (c.hubs || []).map((h) => escapeHtml(h.code)).join(' → ');
        const durMins = c.legs.reduce((a, l) => a + calcSegmentDuration(l.fromStop, l.toStop), 0) + c.layoverMins;
        return `
          <div class="result-item" data-conn-idx="${offset + i}">
            <div class="item-top">
              <span class="item-code">${trainChain}</span>
              <span class="badge amber">Wait ${formatDurationMins(c.layoverMins)}</span>
            </div>
            <div class="item-title">Via ${hubNames}</div>
            <div class="stop-sub">
              ${escapeHtml(c.legs[0].fromStop.station_code)} (${escapeHtml(c.legs[0].fromStop.dep_time)}) → ${hubCodes} → ${escapeHtml(c.legs[c.legs.length - 1].toStop.station_code)} (${escapeHtml(c.legs[c.legs.length - 1].toStop.arr_time)})
            </div>
            <div class="item-meta">
              <span class="badge purple">${changes} Changes</span>
              <span class="badge green">${escapeHtml(c.matchedDays.length === 7 ? 'Daily' : c.matchedDays.join('·'))}</span>
              <span class="badge">${formatDurationMins(durMins)} · ${c.totalDist.toFixed(1)} km</span>
            </div>
          </div>
        `;
      }).join('');
      return hdr + cards;
    };

    const conn3Offset = conn2Offset + connections2.length;
    const conn4Offset = conn3Offset + connections3.length;

    listEl.innerHTML = directHtml + connHeader + connHtml + conn2Header + conn2Html
      + renderExtraMultiSection(connections3, conn3Offset, 4)
      + renderExtraMultiSection(connections4, conn4Offset, 5);
  }

  $('ftResultsList').addEventListener('click', (e) => {
    const item = e.target.closest('.result-item');
    if (!item) return;
    if (item.dataset.connIdx !== undefined) showConnectionDetail(Number(item.dataset.connIdx));
    else if (item.dataset.trainNo) showTrainDetail(item.dataset.trainNo, 'ftDetailPane');
  });
  $('ftSearchBtn').addEventListener('click', renderFromToResults);
  $('ftFromInput').addEventListener('change', renderFromToResults);
  $('ftToInput').addEventListener('change', renderFromToResults);
  $('ftDateInput').addEventListener('change', renderFromToResults);
  if ($('ftMaxTrains')) $('ftMaxTrains').addEventListener('change', renderFromToResults);
  $('swapFtBtn').addEventListener('click', () => {
    const tmp = $('ftFromInput').value;
    $('ftFromInput').value = $('ftToInput').value;
    $('ftToInput').value = tmp;
    renderFromToResults();
  });

  // ==================== LOCAL / METRO & LIVE TRACKER TAB ====================
  function getLocalStationName(stnId) {
    const s = state.localStationMap.get(stnId);
    if (!s) return `Station #${stnId}`;
    const primary = s.names && s.names.length ? s.names[0].name : s.code;
    return `${primary} (${s.code})`;
  }

  function populateLocalFilters() {
    const lineSelect = $('localLineSelect');
    state.local.lines.forEach((l) => {
      const opt = document.createElement('option');
      opt.value = String(l.id);
      opt.textContent = `${l.name} (City ${l.city})`;
      lineSelect.appendChild(opt);
    });

    const dl = $('localStationDatalist');
    state.local.stations.forEach((s) => {
      const opt = document.createElement('option');
      const nm = s.names && s.names.length ? s.names[0].name : s.code;
      opt.value = `${nm} (${s.code})`;
      dl.appendChild(opt);
    });

    setClockToNow();
  }

  function matchLocalStationIds(query) {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const ids = new Set();
    for (const s of state.local.stations) {
      const nameStr = (s.names || []).map((n) => n.name).join(' ');
      const full = `${nameStr} (${s.code}) ${s.code}`.toLowerCase();
      if (full.includes(q)) ids.add(s.id);
    }
    return ids;
  }

  function getTripLiveStatus(trip, refSec) {
    const stops = state.local.stop_times_by_id[String(trip.stop_times_id)] || [];
    if (!stops.length) return { running: false, label: 'No stops' };

    const start = trip.start_time_seconds;
    const end = start + stops[stops.length - 1].dep_time_offset;

    if (refSec < start) {
      const mins = Math.round((start - refSec) / 60);
      return { running: false, label: `Starts in ${mins} min (${formatSecondsToHHMM(start)})` };
    }
    if (refSec > end) {
      return { running: false, label: `Completed at ${formatSecondsToHHMM(end)}` };
    }

    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const arr = start + st.arr_time_offset;
      const dep = start + st.dep_time_offset;
      if (refSec >= arr && refSec <= dep) {
        return {
          running: true,
          atIndex: i,
          between: false,
          label: `At ${getLocalStationName(st.station_id)}`,
        };
      }
      if (i < stops.length - 1) {
        const nextArr = start + stops[i + 1].arr_time_offset;
        if (refSec > dep && refSec < nextArr) {
          return {
            running: true,
            atIndex: i,
            between: true,
            label: `Between ${getLocalStationName(st.station_id)} → ${getLocalStationName(stops[i + 1].station_id)}`,
          };
        }
      }
    }
    return { running: true, label: 'In transit' };
  }

  function getMetroLineColor(lineName) {
    const n = (lineName || '').toLowerCase();
    const palette = [
      ['red', '#dc2626'],
      ['yellow', '#ca8a04'],
      ['blue', '#2563eb'],
      ['green', '#16a34a'],
      ['violet', '#7c3aed'],
      ['purple', '#9333ea'],
      ['pink', '#ec4899'],
      ['magenta', '#c026d3'],
      ['orange', '#ea580c'],
      ['airport express', '#ea580c'],
      ['aqua', '#0891b2'],
      ['grey', '#64748b'],
      ['gray', '#64748b'],
      ['rapid metro', '#0284c7'],
      ['kmrl', '#0d9488'],
      ['line 2a', '#ca8a04'],
      ['line 2b', '#ca8a04'],
      ['line 3', '#0891b2'],
      ['line 7', '#dc2626'],
      ['line 9', '#dc2626'],
      ['line 1', '#2563eb'],
      ['navi line 1', '#0284c7'],
    ];
    const matched = [];
    for (const [key, hex] of palette) {
      if (n.includes(key) && !matched.includes(hex)) matched.push(hex);
    }
    if (!matched.length) return { primary: '#2563eb', colors: ['#2563eb'] };
    return { primary: matched[0], colors: matched };
  }

  function renderMetroLineBadge(line) {
    if (!line) return '';
    const { primary, colors } = getMetroLineColor(line.name);
    const dots = colors
      .map((c) => `<span style="display:inline-block;width:8px;height:8px;border-radius:50%;background:${c};margin-right:4px;vertical-align:middle;box-shadow:0 0 0 1px rgba(255,255,255,0.8);"></span>`)
      .join('');
    return `<span class="badge" style="background:${primary}1f;color:${primary};border:1px solid ${primary}55;font-weight:700;">${dots}${escapeHtml(line.name)}</span>`;
  }

  function renderLocalResults() {
    if (!state.local) return;
    const lineId = $('localLineSelect').value ? Number($('localLineSelect').value) : null;
    saveUiState({
      localLine: $('localLineSelect').value,
      localFrom: $('localFromInput').value,
      localTo: $('localToInput').value,
      onlyLiveNow: $('onlyLiveNowCheck').checked,
      localClock: $('localClockInput').value,
    });
    const fromIds = matchLocalStationIds($('localFromInput').value);
    const toIds = matchLocalStationIds($('localToInput').value);
    const onlyLive = $('onlyLiveNowCheck').checked;
    const refSec = getReferenceSeconds();

    const matches = [];
    for (const trip of state.local.trips) {
      if (lineId !== null && trip.line_id !== lineId) continue;

      if (fromIds || toIds) {
        const stops = state.local.stop_times_by_id[String(trip.stop_times_id)] || [];
        let fromIdx = fromIds ? -1 : 0;
        let toIdx = toIds ? -1 : stops.length - 1;

        for (let i = 0; i < stops.length; i++) {
          if (fromIds && fromIdx === -1 && fromIds.has(stops[i].station_id)) fromIdx = i;
          if (toIds && toIds.has(stops[i].station_id)) toIdx = i;
        }
        if (fromIdx === -1 || toIdx === -1 || fromIdx >= toIdx) continue;
      }

      if (onlyLive) {
        const st = getTripLiveStatus(trip, refSec);
        if (!st.running) continue;
      }

      matches.push(trip);
    }

    const enriched = matches.slice(0, 600).map((t) => ({
      trip: t,
      status: getTripLiveStatus(t, refSec),
    }));
    enriched.sort((a, b) => {
      if (a.status.running !== b.status.running) return a.status.running ? -1 : 1;
      return a.trip.start_time_seconds - b.trip.start_time_seconds;
    });

    $('localResultCount').textContent = `${matches.length.toLocaleString()} trips${matches.length > MAX_RENDER ? ` (top ${MAX_RENDER})` : ''}`;

    const slice = enriched.slice(0, MAX_RENDER);
    const listEl = $('localResultsList');
    if (slice.length === 0) {
      listEl.innerHTML = `<div class="empty-state"><p>No local/metro trips match your filter.</p></div>`;
      return;
    }

    listEl.innerHTML = slice
      .map(({ trip, status }) => {
        const key = `${trip.id}|${trip.calendar_id}`;
        const selected = state.selectedTripKey === key ? 'selected' : '';
        const line = state.localLineMap.get(trip.line_id);
        const name = trip.names && trip.names.length ? trip.names[0].name : trip.id;
        const stops = state.local.stop_times_by_id[String(trip.stop_times_id)] || [];
        const firstSt = stops[0] ? getLocalStationName(stops[0].station_id) : '';
        const lastSt = stops.length ? getLocalStationName(stops[stops.length - 1].station_id) : '';

        return `
          <div class="result-item ${selected}" data-trip-key="${escapeHtml(key)}">
            <div class="item-top">
              <span class="item-code">${formatSecondsToHHMM(trip.start_time_seconds)}</span>
              <span class="badge ${status.running ? 'green' : ''}">${status.running ? 'LIVE NOW' : 'Scheduled'}</span>
            </div>
            <div class="item-title">${escapeHtml(name)}</div>
            <div class="stop-sub">${escapeHtml(firstSt)} → ${escapeHtml(lastSt)} (${stops.length} stops)</div>
            <div class="item-meta">
              ${renderMetroLineBadge(line)}
              <span class="badge">${escapeHtml(status.label)}</span>
            </div>
          </div>
        `;
      })
      .join('');
  }

  function showLocalTripDetail(tripKey) {
    state.selectedTripKey = tripKey;
    saveUiState({ selectedTripKey: tripKey });
    const [id, calStr] = tripKey.split('|');
    const calId = Number(calStr);
    const trip = state.local.trips.find((t) => t.id === id && t.calendar_id === calId);
    if (!trip) return;

    document.querySelectorAll('#localResultsList .result-item').forEach((el) => {
      el.classList.toggle('selected', el.dataset.tripKey === tripKey);
    });

    const refSec = getReferenceSeconds();
    const status = getTripLiveStatus(trip, refSec);
    const line = state.localLineMap.get(trip.line_id);
    const cal = state.localCalendarMap.get(trip.calendar_id);
    const stops = state.local.stop_times_by_id[String(trip.stop_times_id)] || [];
    const name = trip.names && trip.names.length ? trip.names[0].name : trip.id;
    const totalDistKm = stops.length ? (stops[stops.length - 1].distance / 100).toFixed(1) : '0.0';

    const daysNames = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const runningDays = cal
      ? cal.running_days_array
          .split(',')
          .map((v, i) => (v.trim() === '1' ? daysNames[i] : null))
          .filter(Boolean)
          .join(', ')
      : 'Daily';

    const timelineHtml = stops
      .map((st, idx) => {
        const arr = formatSecondsToHHMM(trip.start_time_seconds + st.arr_time_offset);
        const dep = formatSecondsToHHMM(trip.start_time_seconds + st.dep_time_offset);
        let cls = '';
        let marker = '';
        if (status.running && status.atIndex !== undefined) {
          if (idx < status.atIndex) cls = 'passed';
          else if (idx === status.atIndex && !status.between) {
            cls = 'current';
            marker = `<div class="train-marker">🚆 Train is at this station</div>`;
          } else if (idx === status.atIndex && status.between) {
            cls = 'passed';
            marker = `<div class="train-marker">🚆 En route to next station</div>`;
          }
        }
        return `
          <li class="timeline-stop ${cls}">
            <div class="stop-row">
              <span class="stop-name">${escapeHtml(getLocalStationName(st.station_id))}</span>
              <span class="stop-time">${arr}${arr !== dep ? ` – ${dep}` : ''}</span>
            </div>
            <div class="stop-sub">Stop #${st.stop_seq} • ${(st.distance / 100).toFixed(1)} km${st.is_stopping ? '' : ' (Non-stopping)'}</div>
            ${marker}
          </li>
        `;
      })
      .join('');

    const pane = $('localDetailPane');
    const prefix = 'local';
    const prevTab = pane.querySelector('.detail-tab-btn.active')?.dataset.subtab || 'route';
    const startTab = prevTab === 'map' ? 'map' : 'route';

    pane.innerHTML = `
      <div class="detail-header">
        <div>
          <span class="item-code">${formatSecondsToHHMM(trip.start_time_seconds)}</span>
          <h2>${escapeHtml(name)}</h2>
        </div>
        <div class="detail-header-right" style="flex-direction:row;align-items:center;flex-wrap:wrap;">
          ${renderMetroLineBadge(line)}
          <div class="detail-tabs" role="tablist">
            <button class="detail-tab-btn ${startTab === 'route' ? 'active' : ''}" data-subtab="route" role="tab">1. Route &amp; Live Status</button>
            <button class="detail-tab-btn ${startTab === 'map' ? 'active' : ''}" data-subtab="map" role="tab">2. Route on Map</button>
          </div>
        </div>
      </div>

      <div id="${prefix}-subtab-route" class="detail-tab-panel ${startTab === 'route' ? 'active' : ''}">
        <div class="live-banner ${status.running ? '' : 'not-running'}">
          <div>
            ${status.running ? '<span class="pulse-dot"></span>' : ''}
            <strong>${status.running ? 'Estimated Live Position:' : 'Status:'}</strong>
            ${escapeHtml(status.label)}
          </div>
          <span>Ref Time: ${formatSecondsToHHMM(refSec)}</span>
        </div>

        <div class="detail-grid">
          <div class="kv-box"><div class="kv-label">Running Days</div><div class="kv-val">${escapeHtml(runningDays)}</div></div>
          <div class="kv-box"><div class="kv-label">Total Stops</div><div class="kv-val">${stops.length}</div></div>
          <div class="kv-box"><div class="kv-label">Route Distance</div><div class="kv-val">${totalDistKm} km</div></div>
        </div>

        <div class="timeline-section">
          <h3>Route &amp; Stop Timeline</h3>
          <ul class="timeline">${timelineHtml}</ul>
        </div>
      </div>

      <div id="${prefix}-subtab-map" class="detail-tab-panel ${startTab === 'map' ? 'active' : ''}">
        <div class="map-toolbar">
          <div class="map-legend">
            <span><span class="map-dot origin"></span>Origin</span>
            <span><span class="map-dot stop" style="background:${line ? getMetroLineColor(line.name).primary : '#2563eb'};"></span>Stopping</span>
            <span><span class="map-dot pass"></span>Non-stopping</span>
            <span><span class="map-dot dest"></span>Destination</span>
          </div>
          <button class="chip" id="fitLocalMapBtn">Fit Full Route</button>
        </div>
        <div id="localRouteMap" class="route-map-box"></div>
      </div>
    `;

    const mapStops = stops.map((st) => {
      const stn = state.localStationMap.get(st.station_id);
      const arr = formatSecondsToHHMM(trip.start_time_seconds + st.arr_time_offset);
      const dep = formatSecondsToHHMM(trip.start_time_seconds + st.dep_time_offset);
      const sName = getLocalStationName(st.station_id);
      return {
        seq: st.stop_seq,
        code: stn ? (stn.code || '') : '',
        name: sName,
        lat: stn ? stn.lat : null,
        lng: stn ? stn.lng : null,
        platform: '',
        isStop: Boolean(st.is_stopping),
        timeText: arr === dep ? arr : `${arr} – ${dep}`,
        distanceText: `${(st.distance / 100).toFixed(1)} km`,
      };
    });

    const lineColor = line ? getMetroLineColor(line.name).primary : '#1d4ed8';
    let mapInit = false;
    const openMapNow = () => {
      if (!mapInit) {
        mapInit = true;
        initRouteMap('localRouteMap', null, 'fitLocalMapBtn', mapStops, { routeColor: lineColor });
      } else {
        refreshRouteMap('localRouteMap');
      }
    };
    wireDetailSubTabs(pane, prefix, openMapNow);
    if (startTab === 'map') openMapNow();
  }

  $('localResultsList').addEventListener('click', (e) => {
    const item = e.target.closest('.result-item');
    if (item) showLocalTripDetail(item.dataset.tripKey);
  });

  $('localLineSelect').addEventListener('change', renderLocalResults);
  $('localFromInput').addEventListener('input', debounce(renderLocalResults));
  $('localToInput').addEventListener('input', debounce(renderLocalResults));
  $('onlyLiveNowCheck').addEventListener('change', renderLocalResults);
  $('swapLocalBtn').addEventListener('click', () => {
    const tmp = $('localFromInput').value;
    $('localFromInput').value = $('localToInput').value;
    $('localToInput').value = tmp;
    renderLocalResults();
  });
  $('localClockInput').addEventListener('change', () => {
    renderLocalResults();
    if (state.selectedTripKey) showLocalTripDetail(state.selectedTripKey);
  });
  $('localNowBtn').addEventListener('click', () => {
    setClockToNow();
    renderLocalResults();
    if (state.selectedTripKey) showLocalTripDetail(state.selectedTripKey);
  });

  // Draggable Floating Map Button (Left-click + drag to move, click to open)
  (() => {
    const fab = $('floatingMapBtn');
    if (!fab) return;

    const saved = window.innerWidth > 768 ? localStorage.getItem('wimt_fab_pos') : null;
    if (saved) {
      try {
        const { x, y } = JSON.parse(saved);
        if (typeof x === 'number' && typeof y === 'number') {
          fab.style.left = `${Math.min(Math.max(8, x), window.innerWidth - 60)}px`;
          fab.style.top = `${Math.min(Math.max(8, y), window.innerHeight - 60)}px`;
          fab.style.right = 'auto';
          fab.style.bottom = 'auto';
        }
      } catch (_) {}
    }

    let dragging = false;
    let moved = false;
    let startX = 0;
    let startY = 0;
    let origX = 0;
    let origY = 0;

    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      dragging = true;
      moved = false;
      const rect = fab.getBoundingClientRect();
      startX = e.clientX;
      startY = e.clientY;
      origX = rect.left;
      origY = rect.top;
      fab.classList.add('dragging');
      fab.setPointerCapture(e.pointerId);
    });

    fab.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;
      if (!moved && Math.hypot(dx, dy) > 4) moved = true;
      if (moved) {
        const nx = Math.min(Math.max(8, origX + dx), window.innerWidth - fab.offsetWidth - 8);
        const ny = Math.min(Math.max(8, origY + dy), window.innerHeight - fab.offsetHeight - 8);
        fab.style.left = `${nx}px`;
        fab.style.top = `${ny}px`;
        fab.style.right = 'auto';
        fab.style.bottom = 'auto';
      }
    });

    const endDrag = (e) => {
      if (!dragging) return;
      dragging = false;
      fab.classList.remove('dragging');
      if (fab.hasPointerCapture(e.pointerId)) fab.releasePointerCapture(e.pointerId);
      if (moved) {
        const rect = fab.getBoundingClientRect();
        localStorage.setItem('wimt_fab_pos', JSON.stringify({ x: rect.left, y: rect.top }));
      }
    };

    fab.addEventListener('pointerup', endDrag);
    fab.addEventListener('pointercancel', endDrag);
    fab.addEventListener('click', (e) => {
      if (moved) {
        e.preventDefault();
        moved = false;
      }
    });
  })();

  loadAllData();
})();

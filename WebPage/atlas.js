(() => {
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  // Initialize Full-Screen Map
  const map = L.map('atlasMap', {
    center: [22.5, 79.0],
    zoom: 5,
    zoomControl: false,
  });
  L.control.zoom({ position: 'bottomright' }).addTo(map);

  const mapEl = $('atlasMap');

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

            if (lum > 228 || (lum > 172 && sat > 22)) {
              d[i + 3] = 0;
            } else {
              d[i] = 15;
              d[i + 1] = 23;
              d[i + 2] = 42;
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

  const transparentLayer = new TransparentInkLayer({
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });

  const osmLayer = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; OpenStreetMap contributors',
  });

  const topoLayer = L.tileLayer('https://tile.opentopomap.org/{z}/{x}/{y}.png', {
    maxZoom: 17,
    attribution: '&copy; OpenStreetMap &copy; OpenTopoMap',
  });

  let activeBase = transparentLayer.addTo(map);

  // Layer Switcher UI
  $('layersToggleBtn').addEventListener('click', (e) => {
    e.stopPropagation();
    $('layersMenu').classList.toggle('hidden');
  });
  document.addEventListener('click', (e) => {
    if (!e.target.closest('.layers-wrap')) $('layersMenu').classList.add('hidden');
    if (!e.target.closest('.search-pill-wrap')) $('atlasAutocomplete').classList.add('hidden');
    if (!e.target.closest('.ft-ac-wrap')) {
      $('atlasFromDd').classList.add('hidden');
      $('atlasToDd').classList.add('hidden');
    }
  });

  document.querySelectorAll('input[name="basemap"]').forEach((radio) => {
    radio.addEventListener('change', () => {
      mapEl.classList.remove('dark-tiles');
      if (activeBase) map.removeLayer(activeBase);
      if (radio.value === 'transparent') {
        activeBase = transparentLayer.addTo(map);
      } else if (radio.value === 'dark') {
        mapEl.classList.add('dark-tiles');
        activeBase = osmLayer.addTo(map);
      } else if (radio.value === 'osm') {
        activeBase = osmLayer.addTo(map);
      } else if (radio.value === 'topo') {
        activeBase = topoLayer.addTo(map);
      }
    });
  });

  // Drawer Tabs
  document.querySelectorAll('.dtab-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = btn.dataset.dtab;
      document.querySelectorAll('.dtab-btn').forEach((b) => b.classList.toggle('active', b === btn));
      document.querySelectorAll('.dtab-panel').forEach((p) => p.classList.toggle('active', p.id === `dtab-${target}`));
    });
  });

  $('drawerCloseBtn').addEventListener('click', () => {
    $('atlasDrawer').classList.add('hidden');
  });

  // Data State
  const state = {
    trains: [],
    stations: [],
    trainByNo: new Map(),
    stationByCode: new Map(),
    routes: {},
    routeLayerGroup: L.layerGroup().addTo(map),
    currentBounds: null,
    ftResults: null,
    ftConnections: [],
  };

  async function loadAtlasData() {
    try {
      const [trainsRes, stationsRes, routesRes] = await Promise.all([
        fetch('../train_data/trains.json'),
        fetch('../train_data/stations.json'),
        fetch('../train_data/intercity_routes.json'),
      ]);

      const trainsJson = await trainsRes.json();
      const stationsJson = await stationsRes.json();
      const routesJson = await routesRes.json();

      state.trains = trainsJson.trains || [];
      state.stations = stationsJson.stations || [];
      for (const t of state.trains) state.trainByNo.set(t.train_no, t);
      for (const s of state.stations) {
        if (s.station_code) state.stationByCode.set(s.station_code.toUpperCase(), s);
      }
      state.routes = routesJson.routes || {};

      const params = new URLSearchParams(window.location.search);
      const requested = params.get('train');
      if (requested && state.trainByNo.has(requested)) {
        selectTrain(requested);
      } else if (state.trainByNo.has('15636')) {
        selectTrain('15636');
      } else if (state.trainByNo.has('12951')) {
        selectTrain('12951');
      }
    } catch (err) {
      console.error(err);
    }
  }

  // Autocomplete Search
  function updateAutocomplete() {
    const q = $('atlasSearchInput').value.trim().toLowerCase();
    const menu = $('atlasAutocomplete');
    if (!q) {
      menu.classList.add('hidden');
      return;
    }

    const matches = [];
    for (const t of state.trains) {
      const hay = `${t.train_no} ${t.train_name}`.toLowerCase();
      if (hay.includes(q)) {
        matches.push(t);
        if (matches.length >= 25) break;
      }
    }

    if (!matches.length) {
      menu.innerHTML = `<div class="ac-item"><div class="ac-sub">No trains found</div></div>`;
      menu.classList.remove('hidden');
      return;
    }

    menu.innerHTML = matches
      .map((t) => {
        const r = state.routes[t.train_no];
        const stopsLabel = r ? `${r.stops.length} stops` : 'Metadata';
        return `
          <div class="ac-item" data-tno="${escapeHtml(t.train_no)}">
            <div class="ac-left">
              <div class="ac-title"><span class="code-badge">${escapeHtml(t.train_no)}</span> ${escapeHtml(t.train_name)}</div>
              <div class="ac-sub">${escapeHtml(t.train_type || '')} · ${stopsLabel}</div>
            </div>
          </div>
        `;
      })
      .join('');
    menu.classList.remove('hidden');
  }

  $('atlasSearchInput').addEventListener('input', updateAutocomplete);
  $('atlasSearchInput').addEventListener('focus', updateAutocomplete);
  $('atlasClearBtn').addEventListener('click', () => {
    $('atlasSearchInput').value = '';
    $('atlasAutocomplete').classList.add('hidden');
  });
  $('atlasAutocomplete').addEventListener('click', (e) => {
    const item = e.target.closest('.ac-item');
    if (item && item.dataset.tno) {
      $('atlasAutocomplete').classList.add('hidden');
      selectTrain(item.dataset.tno);
    }
  });

  function selectTrain(trainNo) {
    const t = state.trainByNo.get(trainNo);
    if (!t) return;

    document.querySelector('.drawer-tabs').classList.remove('hidden');
    $('drawerFitBtn').style.display = '';

    $('atlasSearchInput').value = `${t.train_no} · ${t.train_name}`;
    $('drawerTrainNo').textContent = t.train_no;
    $('drawerTrainType').textContent = t.train_type || 'TRAIN';
    $('drawerTrainName').textContent = t.train_name;

    const route = state.routes[t.train_no];
    const stops = route ? route.stops : [];
    const days = route && route.running_days && route.running_days.length ? route.running_days.join(', ') : 'Daily / Check schedule';
    $('drawerSubMeta').textContent = stops.length
      ? `${stops.length} stops • ${stops[0].station_code} → ${stops[stops.length - 1].station_code} • ${days}`
      : 'No stoppages found';

    $('drawerDistBadge').textContent = stops.length ? `${stops[stops.length - 1].distance_km.toFixed(1)} km` : '';

    // Clear & Plot on Map
    state.routeLayerGroup.clearLayers();
    const latLngs = [];
    const markerBySeq = new Map();

    stops.forEach((st, idx) => {
      const stn = state.stationByCode.get((st.station_code || '').toUpperCase());
      if (!stn || typeof stn.lat !== 'number' || typeof stn.lng !== 'number' || (stn.lat === 0 && stn.lng === 0)) return;

      const isFirst = idx === 0;
      const isLast = idx === stops.length - 1;
      const pos = [stn.lat, stn.lng];
      latLngs.push(pos);

      const isStop = isFirst || isLast || st.halt_mins > 0;
      const marker = L.circleMarker(pos, {
        radius: isFirst || isLast ? 8 : (isStop ? 5.5 : 3),
        color: isFirst || isLast ? '#ffffff' : '#1d4ed8',
        weight: isStop ? 2 : 1,
        fillColor: isFirst ? '#22c55e' : isLast ? '#ef4444' : '#ffffff',
        fillOpacity: isStop ? 1 : 0.35,
      });

      const allPfs = stn.platform_directions && stn.platform_directions.length
        ? `<div style="margin-top:6px;padding-top:5px;border-top:1px solid #cbd5e1;font-size:11px;"><strong>Station Platforms (${stn.platform_directions.length}):</strong><br/>${stn.platform_directions
            .slice(0, 6)
            .map((p) => `PF ${escapeHtml(p.platform_number)}: ${escapeHtml(p.prev_station || '—')} → ${escapeHtml(p.next_station || '—')}`)
            .join('<br/>')}</div>`
        : '';

      marker.bindPopup(`
        <div style="min-width:195px;color:#0f172a;font-size:12.5px;">
          <div style="font-weight:700;font-size:13.5px;">${escapeHtml(st.station_name)} (${escapeHtml(st.station_code)})</div>
          <div style="color:#475569;margin-top:2px;">Stop #${st.seq} · Day ${st.day} · ${st.distance_km.toFixed(1)} km</div>
          <div style="margin-top:3px;">Arr: <strong>${escapeHtml(st.arr_time)}</strong> | Dep: <strong>${escapeHtml(st.dep_time)}</strong></div>
          ${st.platform ? `<div style="margin-top:3px;color:#1d4ed8;font-weight:700;">Train Platform: PF ${escapeHtml(st.platform)}</div>` : ''}
          ${allPfs}
        </div>
      `);

      marker.addTo(state.routeLayerGroup);
      markerBySeq.set(st.seq, { marker, pos });
    });

    if (latLngs.length >= 2) {
      L.polyline(latLngs, { color: '#38bdf8', weight: 8, opacity: 0.3 }).addTo(state.routeLayerGroup);
      const coreLine = L.polyline(latLngs, { color: '#ffffff', weight: 3.5, opacity: 0.95 }).addTo(state.routeLayerGroup);
      // Bring markers on top of polylines
      markerBySeq.forEach(({ marker }) => marker.bringToFront());
      state.currentBounds = coreLine.getBounds();
      const rightPad = window.innerWidth > 820 ? 420 : 30;
      map.invalidateSize();
      map.fitBounds(state.currentBounds, {
        paddingTopLeft: [40, 75],
        paddingBottomRight: [rightPad, 40],
        maxZoom: 12,
      });
    }

    $('drawerFitBtn').onclick = () => {
      if (state.currentBounds) {
        const rightPad = window.innerWidth > 820 ? 420 : 30;
        map.fitBounds(state.currentBounds, {
          paddingTopLeft: [40, 75],
          paddingBottomRight: [rightPad, 40],
          maxZoom: 12,
        });
      }
    };

    // Render Route Timeline in Drawer
    $('drawerTimeline').innerHTML = stops
      .map((st, idx) => {
        const isStop = idx === 0 || idx === stops.length - 1 || st.halt_mins > 0;
        const cls = `${idx === 0 ? 'origin' : idx === stops.length - 1 ? 'dest' : ''} ${isStop ? 'is-stop' : 'is-pass'}`;
        return `
          <li class="atlas-stop ${cls}" data-seq="${st.seq}">
            <div class="stop-times">
              <div class="arr">${idx === 0 ? st.dep_time : st.arr_time}</div>
              <div class="dep">${idx === 0 ? 'Starts' : idx === stops.length - 1 ? 'Ends' : st.dep_time}</div>
            </div>
            <div class="stop-track"><span class="stop-node"></span></div>
            <div class="stop-info">
              <div class="sname">${escapeHtml(st.station_name)}${st.platform ? `<span class="pf-tag">PF ${escapeHtml(st.platform)}</span>` : ''}</div>
              <div class="smeta">${escapeHtml(st.station_code)} · Day ${st.day} · ${st.distance_km.toFixed(1)} km${st.halt_mins > 0 && idx > 0 && idx < stops.length - 1 ? ` · ${st.halt_mins}m` : ''}</div>
            </div>
          </li>
        `;
      })
      .join('');

    $('drawerTimeline').querySelectorAll('.atlas-stop').forEach((el) => {
      el.addEventListener('click', () => {
        const target = markerBySeq.get(Number(el.dataset.seq));
        if (!target) return;
        map.flyTo(target.pos, 11, { duration: 0.7 });
        target.marker.openPopup();
      });
    });

    // Render Train & Coaches Tab
    const coachesHtml = t.coach_position
      ? `<div style="font-weight:700;margin-bottom:6px;">Rake Composition (${escapeHtml(t.coach_position.rake_type || 'Standard')})</div>
         <div class="coach-wrap">${t.coach_position.coaches.map((c) => `<span class="d-coach">${escapeHtml(c)}</span>`).join('')}</div>`
      : `<div style="color:#94a3b8;">No coach layout bundled for this train.</div>`;

    $('drawerInfoBody').innerHTML = `
      <div class="info-kv">
        <div class="ikv-box"><div class="ikv-l">Classes</div><div class="ikv-v">${escapeHtml((t.classes || []).join(', ') || '—')}</div></div>
        <div class="ikv-box"><div class="ikv-l">Type</div><div class="ikv-v">${escapeHtml(t.train_type || '—')}</div></div>
        <div class="ikv-box"><div class="ikv-l">Speed</div><div class="ikv-v">${escapeHtml(t.speed_type || 'Standard')}</div></div>
        <div class="ikv-box"><div class="ikv-l">Coaches</div><div class="ikv-v">${escapeHtml(t.num_cars ?? (t.coach_position ? t.coach_position.coaches.length : '—'))}</div></div>
      </div>
      ${coachesHtml}
    `;

    $('atlasDrawer').classList.remove('hidden');
  }

  // ==================== FROM -> TO + DATE SEARCH ON ATLAS ====================
  const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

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

  function getSelectedWeekday() {
    const val = $('atlasDateInput')?.value;
    if (!val) return null;
    const [y, m, d] = val.split('-').map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d).getDay();
  }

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

  function wireAtlasStationAc(inputId, ddId) {
    const input = $(inputId);
    const dd = $(ddId);
    if (!input || !dd) return;
    const show = () => {
      const q = input.value.trim().toLowerCase();
      if (!q) { dd.classList.add('hidden'); return; }
      const hits = [];
      for (const s of state.stations) {
        if (`${s.station_code} ${s.title}`.toLowerCase().includes(q)) {
          hits.push(s);
          if (hits.length >= 20) break;
        }
      }
      if (!hits.length) { dd.classList.add('hidden'); return; }
      dd.innerHTML = hits.map((s) => `
        <div class="ac-item" data-val="${escapeHtml(s.title)} (${escapeHtml(s.station_code)})">
          <div class="ac-left"><div class="ac-title">${escapeHtml(s.title)}</div></div>
          <span class="code-badge">${escapeHtml(s.station_code)}</span>
        </div>
      `).join('');
      dd.classList.remove('hidden');
    };
    input.addEventListener('input', show);
    input.addEventListener('click', (e) => { e.stopPropagation(); if (input.value.trim()) show(); });
    input.addEventListener('focus', () => { if (input.value.trim()) show(); });
    dd.addEventListener('click', (e) => {
      const item = e.target.closest('.ac-item');
      if (!item) return;
      input.value = item.dataset.val;
      dd.classList.add('hidden');
      runAtlasFromToSearch();
    });
  }

  wireAtlasStationAc('atlasFromInput', 'atlasFromDd');
  wireAtlasStationAc('atlasToInput', 'atlasToDd');

  function getMatchingConnectionDays(days1Mask, leg1FromDay, leg1HubDay, arr1Min, days2Mask, leg2HubDay, dep2Min) {
    if (!days1Mask || !days2Mask) return [];
    const overnight = dep2Min < arr1Min ? 1 : 0;
    const boardingDays = [];
    for (let d1 = 0; d1 < 7; d1++) {
      if (!(days1Mask & (1 << d1))) continue;
      const hubArrWd = (d1 + (leg1HubDay - 1)) % 7;
      const hubDepWd = (hubArrWd + overnight) % 7;
      const d2 = (hubDepWd - (leg2HubDay - 1) + 70) % 7;
      if (days2Mask & (1 << d2)) boardingDays.push((d1 + (leg1FromDay - 1)) % 7);
    }
    return boardingDays;
  }

  function findAtlasConnections(fromCodes, toCodes, selectedWd) {
    const hubMap = new Map();
    for (const [tno, route] of Object.entries(state.routes)) {
      const stops = route.stops || [];
      let fromStop = null;
      const mask = route.running_days_int || 127;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (!fromStop && fromCodes.has(c)) {
          if (selectedWd !== null && !(mask & (1 << ((selectedWd - (st.day - 1) + 70) % 7)))) break;
          fromStop = st;
        } else if (fromStop && !toCodes.has(c)) {
          let arr = hubMap.get(c);
          if (!arr) { arr = []; hubMap.set(c, arr); }
          if (arr.length < 50) arr.push({ train_no: tno, fromStop, hubStop: st, arrMin: timeStrToMins(st.arr_time), mask });
        }
      }
    }

    const conns = [];
    const seen = new Set();
    for (const [tno2, route2] of Object.entries(state.routes)) {
      const stops2 = route2.stops || [];
      let toIdx = -1, toStop = null;
      for (let i = stops2.length - 1; i >= 0; i--) {
        const st = stops2[i];
        if (!(i === 0 || i === stops2.length - 1 || st.halt_mins > 0)) continue;
        if (toCodes.has((st.station_code || '').toUpperCase())) { toIdx = i; toStop = st; break; }
      }
      if (toIdx <= 0 || !toStop) continue;
      const mask2 = route2.running_days_int || 127;
      for (let i = 0; i < toIdx; i++) {
        const hub2 = stops2[i];
        if (!(i === 0 || hub2.halt_mins > 0)) continue;
        const hCode = (hub2.station_code || '').toUpperCase();
        const l1List = hubMap.get(hCode);
        if (!l1List) continue;
        const dep2Min = timeStrToMins(hub2.dep_time);
        for (const l1 of l1List) {
          if (l1.train_no === tno2) continue;
          const key = `${l1.train_no}|${tno2}`;
          if (seen.has(key)) continue;
          const layover = (dep2Min - l1.arrMin + 1440) % 1440;
          if (layover < 30 || layover > 720) continue;
          const bWds = getMatchingConnectionDays(l1.mask, l1.fromStop.day, l1.hubStop.day, l1.arrMin, mask2, hub2.day, dep2Min);
          if (!bWds.length) continue;
          if (selectedWd !== null && !bWds.includes(selectedWd)) continue;
          seen.add(key);
          const t1 = state.trainByNo.get(l1.train_no);
          const t2 = state.trainByNo.get(tno2);
          const d1 = Math.max(0, l1.hubStop.distance_km - l1.fromStop.distance_km);
          const d2 = Math.max(0, toStop.distance_km - hub2.distance_km);
          conns.push({
            hubCode: hCode,
            hubName: hub2.station_name,
            layoverMins: layover,
            boardingWeekdays: bWds,
            matchedDays: bWds.map((d) => DAY_NAMES[d]),
            totalDist: d1 + d2,
            legs: [
              { train_no: l1.train_no, train_name: t1 ? t1.train_name : l1.train_no, fromStop: l1.fromStop, toStop: l1.hubStop, dist: d1 },
              { train_no: tno2, train_name: t2 ? t2.train_name : tno2, fromStop: hub2, toStop, dist: d2 },
            ],
          });
          if (conns.length >= 160) break;
        }
        if (conns.length >= 160) break;
      }
      if (conns.length >= 160) break;
    }
    conns.sort((a, b) => (a.totalDist + a.layoverMins * 0.5) - (b.totalDist + b.layoverMins * 0.5));
    return conns.slice(0, 20);
  }

  function plotAtlasConnection(conn) {
    state.routeLayerGroup.clearLayers();
    const legColors = ['#38bdf8', '#a855f7', '#14b8a6'];
    const allBounds = [];

    conn.legs.forEach((lg, li) => {
      const r = state.routes[lg.train_no];
      if (!r || !r.stops) return;
      const f = lg.fromStop.station_code.toUpperCase();
      const t = lg.toStop.station_code.toUpperCase();
      let started = false;
      const pts = [];
      for (let i = 0; i < r.stops.length; i++) {
        const st = r.stops[i];
        const c = (st.station_code || '').toUpperCase();
        if (!started && c === f) started = true;
        if (started) {
          const stn = state.stationByCode.get(c);
          if (stn && typeof stn.lat === 'number' && typeof stn.lng === 'number' && (stn.lat !== 0 || stn.lng !== 0)) {
            pts.push({ ...st, lat: stn.lat, lng: stn.lng, isStop: i === 0 || i === r.stops.length - 1 || st.halt_mins > 0 });
          }
          if (c === t) break;
        }
      }
      const col = legColors[li % legColors.length];
      if (pts.length >= 2) {
        const ll = pts.map((p) => [p.lat, p.lng]);
        const lineTip = `<strong>Leg ${li + 1}: ${escapeHtml(lg.train_no)} ${escapeHtml(lg.train_name)}</strong><br/>${escapeHtml(lg.fromStop.station_name)} (${escapeHtml(lg.fromStop.station_code)}) ${escapeHtml(lg.fromStop.dep_time)} → ${escapeHtml(lg.toStop.station_name)} (${escapeHtml(lg.toStop.station_code)}) ${escapeHtml(lg.toStop.arr_time)} · ${lg.dist.toFixed(1)} km`;
        L.polyline(ll, { color: col, weight: 5, opacity: 0.9, dashArray: li > 0 ? '8, 6' : null })
          .bindTooltip(lineTip, { sticky: true })
          .addTo(state.routeLayerGroup);
        allBounds.push(...ll);
      }
      pts.slice(1, -1).forEach((s) => {
        const stopTip = `<strong>${escapeHtml(s.station_name)} (${escapeHtml(s.station_code)})</strong><br/>Leg ${li + 1} (${escapeHtml(lg.train_no)}): ${escapeHtml(s.arr_time)} – ${escapeHtml(s.dep_time)}${s.platform ? ` · PF ${escapeHtml(s.platform)}` : ''}`;
        L.circleMarker([s.lat, s.lng], {
          radius: s.isStop ? 4.5 : 2.5,
          color: '#fff',
          weight: 1,
          fillColor: col,
          fillOpacity: s.isStop ? 0.95 : 0.35,
        })
          .bindTooltip(stopTip, { direction: 'top' })
          .bindPopup(`<div style="color:#0f172a;font-size:12px;">${stopTip}</div>`)
          .addTo(state.routeLayerGroup);
      });
    });

    const firstLeg = conn.legs[0];
    const firstStn = state.stationByCode.get(firstLeg.fromStop.station_code.toUpperCase());
    if (firstStn) {
      const origTip = `<strong>Origin: ${escapeHtml(firstStn.title)} (${escapeHtml(firstStn.station_code)})</strong><br/>Leg 1 (${escapeHtml(firstLeg.train_no)}): Dep ${escapeHtml(firstLeg.fromStop.dep_time)}`;
      L.circleMarker([firstStn.lat, firstStn.lng], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#22c55e', fillOpacity: 1 })
        .bindTooltip(origTip, { direction: 'top' })
        .bindPopup(`<div style="color:#0f172a;font-size:12px;">${origTip}</div>`)
        .addTo(state.routeLayerGroup);
    }
    const lastLeg = conn.legs[conn.legs.length - 1];
    const lastStn = state.stationByCode.get(lastLeg.toStop.station_code.toUpperCase());
    if (lastStn) {
      const destTip = `<strong>Destination: ${escapeHtml(lastStn.title)} (${escapeHtml(lastStn.station_code)})</strong><br/>Leg ${conn.legs.length} (${escapeHtml(lastLeg.train_no)}): Arr ${escapeHtml(lastLeg.toStop.arr_time)}`;
      L.circleMarker([lastStn.lat, lastStn.lng], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#ef4444', fillOpacity: 1 })
        .bindTooltip(destTip, { direction: 'top' })
        .bindPopup(`<div style="color:#0f172a;font-size:12px;">${destTip}</div>`)
        .addTo(state.routeLayerGroup);
    }

    for (let li = 0; li < conn.legs.length - 1; li++) {
      const hCode = conn.legs[li].toStop.station_code;
      const hName = conn.legs[li].toStop.station_name;
      const hStn = state.stationByCode.get(hCode.toUpperCase());
      if (hStn) {
        const hubDetail = `<strong>Change Train: ${escapeHtml(hName)} (${escapeHtml(hCode)})</strong><br/>Arr ${escapeHtml(conn.legs[li].train_no)} at ${escapeHtml(conn.legs[li].toStop.arr_time)} → Dep ${escapeHtml(conn.legs[li + 1].train_no)} at ${escapeHtml(conn.legs[li + 1].fromStop.dep_time)}<br/>Wait: ${formatDurationMins(conn.layoverMins)}`;
        L.circleMarker([hStn.lat, hStn.lng], { radius: 15, color: '#f59e0b', weight: 3, fillColor: '#fbbf24', fillOpacity: 0.3 }).addTo(state.routeLayerGroup);
        L.circleMarker([hStn.lat, hStn.lng], { radius: 8, color: '#fff', weight: 2.5, fillColor: '#f59e0b', fillOpacity: 1 })
          .bindTooltip(hubDetail, { permanent: true, direction: 'top', offset: [0, -10] })
          .bindPopup(`<div style="color:#0f172a;font-size:12px;">${hubDetail}</div>`)
          .addTo(state.routeLayerGroup);
      }
    }

    if (allBounds.length) {
      state.currentBounds = L.latLngBounds(allBounds);
      const rightPad = window.innerWidth > 820 ? 420 : 30;
      map.invalidateSize();
      map.fitBounds(state.currentBounds, { paddingTopLeft: [40, 75], paddingBottomRight: [rightPad, 40], maxZoom: 12 });
    }
  }

  function plotAtlasDirectRoute(trainNo) {
    state.routeLayerGroup.clearLayers();
    const route = state.routes[trainNo];
    const stops = route ? route.stops : [];
    const latLngs = [];

    stops.forEach((st, idx) => {
      const stn = state.stationByCode.get((st.station_code || '').toUpperCase());
      if (!stn || typeof stn.lat !== 'number' || typeof stn.lng !== 'number' || (stn.lat === 0 && stn.lng === 0)) return;
      const isFirst = idx === 0;
      const isLast = idx === stops.length - 1;
      const isStop = isFirst || isLast || st.halt_mins > 0;
      const pos = [stn.lat, stn.lng];
      latLngs.push(pos);

      const tip = `<strong>${escapeHtml(st.station_name)} (${escapeHtml(st.station_code)})</strong><br/>Stop #${st.seq} · Day ${st.day}<br/>Arr: ${escapeHtml(st.arr_time)} | Dep: ${escapeHtml(st.dep_time)}${st.platform ? ` · PF ${escapeHtml(st.platform)}` : ''}`;
      L.circleMarker(pos, {
        radius: isFirst || isLast ? 8 : (isStop ? 5.5 : 3),
        color: isFirst || isLast ? '#ffffff' : '#1d4ed8',
        weight: isStop ? 2 : 1,
        fillColor: isFirst ? '#22c55e' : isLast ? '#ef4444' : '#ffffff',
        fillOpacity: isStop ? 1 : 0.35,
      })
        .bindTooltip(tip, { direction: 'top' })
        .bindPopup(`<div style="color:#0f172a;font-size:12px;">${tip}</div>`)
        .addTo(state.routeLayerGroup);
    });

    if (latLngs.length >= 2) {
      L.polyline(latLngs, { color: '#38bdf8', weight: 8, opacity: 0.3 }).addTo(state.routeLayerGroup);
      const coreLine = L.polyline(latLngs, { color: '#ffffff', weight: 3.5, opacity: 0.95 }).addTo(state.routeLayerGroup);
      state.currentBounds = coreLine.getBounds();
      const rightPad = window.innerWidth > 820 ? 420 : 30;
      map.invalidateSize();
      map.fitBounds(state.currentBounds, { paddingTopLeft: [40, 75], paddingBottomRight: [rightPad, 40], maxZoom: 12 });
    }
  }

  function renderAtlasFromToDrawer() {
    const res = state.ftResults;
    if (!res) return;

    document.querySelector('.drawer-tabs').classList.add('hidden');
    document.querySelectorAll('.dtab-panel').forEach((p) => p.classList.toggle('active', p.id === 'dtab-route'));

    $('drawerTrainNo').textContent = `${res.fromLabel} → ${res.toLabel}`;
    $('drawerTrainType').textContent = res.dayLabel || 'All Days';
    $('drawerTrainName').textContent = `${res.direct.length} Direct · ${res.connections.length} Connecting`;
    $('drawerSubMeta').textContent = 'Click any direct or connecting train to view on map';
    $('drawerDistBadge').textContent = '';
    $('drawerFitBtn').style.display = 'none';

    const directHtml = res.direct.slice(0, 40).map((m) => `
      <div class="atlas-res-card" data-atlas-direct="${escapeHtml(m.train_no)}">
        <div class="atlas-res-top">
          <span class="code-badge">${escapeHtml(m.train_no)}</span>
          <span class="type-badge">${escapeHtml(m.fromStop.dep_time)} → ${escapeHtml(m.toStop.arr_time)}</span>
        </div>
        <div class="atlas-res-title">${escapeHtml(m.train_name)}</div>
        <div class="atlas-res-sub">Direct · ${m.dist.toFixed(1)} km · ${formatDurationMins(calcSegmentDuration(m.fromStop, m.toStop))}</div>
      </div>
    `).join('');

    const connHtml = res.connections.map((c, idx) => {
      const totalMins = c.legs.reduce((a, l) => a + calcSegmentDuration(l.fromStop, l.toStop), 0) + c.layoverMins;
      return `
        <div class="atlas-res-card" data-atlas-conn="${idx}">
          <div class="atlas-res-top">
            <span class="code-badge">${escapeHtml(c.legs[0].train_no)} → ${escapeHtml(c.legs[1].train_no)}</span>
            <span class="type-badge">Wait ${formatDurationMins(c.layoverMins)}</span>
          </div>
          <div class="atlas-res-title">Change at ${escapeHtml(c.hubName)} (${escapeHtml(c.hubCode)})</div>
          <div class="atlas-res-sub">${escapeHtml(c.matchedDays.length === 7 ? 'Daily' : c.matchedDays.join('·'))} · ${formatDurationMins(totalMins)} · ${c.totalDist.toFixed(1)} km</div>
        </div>
      `;
    }).join('');

    $('drawerTimeline').innerHTML = (directHtml + connHtml) || '<div style="color:#94a3b8;padding:12px;">No direct or connecting trains found.</div>';

    $('drawerTimeline').querySelectorAll('[data-atlas-direct]').forEach((el) => {
      el.addEventListener('click', () => {
        plotAtlasDirectRoute(el.dataset.atlasDirect);
        $('drawerTimeline').querySelectorAll('.atlas-res-card').forEach((x) => x.classList.remove('active'));
        el.classList.add('active');
      });
    });

    $('drawerTimeline').querySelectorAll('[data-atlas-conn]').forEach((el) => {
      el.addEventListener('click', () => {
        const c = state.ftConnections[Number(el.dataset.atlasConn)];
        if (!c) return;
        plotAtlasConnection(c);
        $('drawerTimeline').querySelectorAll('.atlas-res-card').forEach((x) => x.classList.remove('active'));
        el.classList.add('active');
      });
    });

    if (res.direct.length) {
      plotAtlasDirectRoute(res.direct[0].train_no);
      const firstCard = $('drawerTimeline').querySelector('[data-atlas-direct]');
      if (firstCard) firstCard.classList.add('active');
    } else if (res.connections.length) {
      plotAtlasConnection(res.connections[0]);
      const firstCard = $('drawerTimeline').querySelector('[data-atlas-conn]');
      if (firstCard) firstCard.classList.add('active');
    }

    $('atlasDrawer').classList.remove('hidden');
  }

  function runAtlasFromToSearch() {
    const fromCodes = resolveStationCodes($('atlasFromInput').value);
    const toCodes = resolveStationCodes($('atlasToInput').value);
    if (!fromCodes || !toCodes || !fromCodes.size || !toCodes.size) return;

    const selectedWd = getSelectedWeekday();
    const direct = [];
    for (const [tno, route] of Object.entries(state.routes)) {
      const stops = route.stops || [];
      let fromStop = null, fromIdx = -1, toStop = null;
      for (let i = 0; i < stops.length; i++) {
        const st = stops[i];
        if (!(i === 0 || i === stops.length - 1 || st.halt_mins > 0)) continue;
        const c = (st.station_code || '').toUpperCase();
        if (fromIdx === -1 && fromCodes.has(c)) { fromIdx = i; fromStop = st; }
        else if (fromIdx !== -1 && toCodes.has(c)) { toStop = st; break; }
      }
      if (fromStop && toStop) {
        if (selectedWd !== null) {
          const mask = route.running_days_int || 127;
          if (!(mask & (1 << ((selectedWd - (fromStop.day - 1) + 70) % 7)))) continue;
        }
        const t = state.trainByNo.get(tno);
        direct.push({
          train_no: tno,
          train_name: t ? t.train_name : tno,
          fromStop,
          toStop,
          dist: Math.max(0, toStop.distance_km - fromStop.distance_km),
        });
      }
    }
    direct.sort((a, b) => a.fromStop.dep_time.localeCompare(b.fromStop.dep_time));
    const connections = findAtlasConnections(fromCodes, toCodes, selectedWd);
    state.ftConnections = connections;
    state.ftResults = {
      fromLabel: [...fromCodes][0],
      toLabel: [...toCodes][0],
      dayLabel: selectedWd !== null ? DAY_NAMES[selectedWd] : 'All Days',
      direct,
      connections,
    };
    renderAtlasFromToDrawer();
  }

  $('atlasFindBtn').addEventListener('click', runAtlasFromToSearch);
  $('atlasDateInput').addEventListener('change', runAtlasFromToSearch);
  $('atlasSwapBtn').addEventListener('click', () => {
    const tmp = $('atlasFromInput').value;
    $('atlasFromInput').value = $('atlasToInput').value;
    $('atlasToInput').value = tmp;
    runAtlasFromToSearch();
  });

  loadAtlasData();
})();

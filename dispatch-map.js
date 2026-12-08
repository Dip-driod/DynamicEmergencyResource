function createDispatchMap(center, selectLocation) {
  const status = document.getElementById('mapStatus');
  if (!window.L) {
    status.textContent = 'Leaflet could not load. The incident and ambulance tables are still available.';
    return null;
  }

  const map = L.map('map', {
    zoomControl: true, scrollWheelZoom: true, doubleClickZoom: true, worldCopyJump: true, minZoom: 3
  }).setView(center, 12);
  const mapPanel = document.querySelector('.map-panel');
  const fullscreenButton = document.getElementById('fullscreenMapBtn');
  const tiles = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
  }).addTo(map);
  tiles.on('tileerror', () => {
    status.textContent = 'Some map tiles could not load. Simulated positions are still visible.';
  });
  const unitLayer = L.layerGroup().addTo(map);
  const incidentLayer = L.layerGroup().addTo(map);
  const lineLayer = L.layerGroup().addTo(map);
  const guideLayer = L.layerGroup().addTo(map);
  const colors = { CRITICAL: '#dc2626', HIGH: '#f97316', MEDIUM: '#facc15', LOW: '#22a06b' };
  const markers = { resources: new Map(), incidents: new Map(), lines: new Map() };
  const guideMarkers = new Map();
  let previousRoute = null;
  const point = item => [item.latitude, item.longitude];
  const pin = L.circleMarker(center, {
    radius: 10, color: '#fff', weight: 3, fillColor: '#2563eb', fillOpacity: 1
  }).bindTooltip('Selected incident location', { permanent: true, direction: 'top', offset: [0, -8] });
  let canPickLocation;
  let selectedPoint = null;
  let resources = [];
  let incidents = [];
  let didInitialFit = false;
  let demoRun = null;
  let originalHalo = null;
  let previousDestinations = new Map();
  let changedDestinations = new Set();
  let demoStep = null;

  function updateLocationControl(enabled) {
    if (canPickLocation === enabled) return;
    canPickLocation = enabled;
    if (!enabled && selectedPoint) {
      selectedPoint = null;
      map.removeLayer(pin);
    }
    status.textContent = enabled
      ? 'Click anywhere on the map or enter coordinates to choose an incident location.'
      : 'Dashed lines show active assignments.';
  }

  function selectPoint(latitude, longitude) {
    selectedPoint = [latitude, longitude];
    pin.setLatLng(selectedPoint).addTo(map);
    selectLocation(latitude, longitude);
    status.textContent = 'Selected location marked. Confirm the incident in the reporting form.';
  }

  map.on('click', ({ latlng }) => {
    if (!canPickLocation) return;
    if (latlng.lat < -90 || latlng.lat > 90) {
      status.textContent = 'Choose a valid latitude and longitude.';
      return;
    }
    const longitude = ((latlng.lng + 180) % 360 + 360) % 360 - 180;
    selectPoint(latlng.lat, longitude);
  });

  function fitPoints(points) {
    if (!points.length) {
      map.setView(center, 12, { animate: true });
      status.textContent = 'No markers to fit. Showing the Guwahati region.';
      return;
    }
    if (points.length === 1) {
      map.setView(points[0], Math.min(map.getZoom(), 14), { animate: true });
      return;
    }
    map.fitBounds(L.latLngBounds(points), { padding: [36, 36], maxZoom: 14, animate: true });
  }

  document.getElementById('centerFleetBtn').addEventListener('click', () => {
    fitPoints(resources.map(point));
    status.textContent = resources.length
      ? 'Map centered on the ambulance fleet.' : 'No ambulance locations are available.';
  });
  document.getElementById('fitMarkersBtn').addEventListener('click', () => {
    fitPoints([
      ...resources.map(point), ...incidents.map(point),
      ...(selectedPoint ? [selectedPoint] : [])
    ]);
    if (resources.length || incidents.length || selectedPoint) status.textContent = 'Showing all ambulance and incident markers.';
  });
  fullscreenButton.addEventListener('click', async () => {
    try {
      if (document.fullscreenElement === mapPanel) await document.exitFullscreen();
      else if (mapPanel.requestFullscreen) await mapPanel.requestFullscreen();
      else {
        status.textContent = 'Fullscreen view is not supported by this browser.';
        return;
      }
    } catch (error) {
      status.textContent = `Could not change fullscreen view: ${error.message}`;
    }
  });
  document.addEventListener('fullscreenchange', () => {
    const fullscreen = document.fullscreenElement === mapPanel;
    fullscreenButton.textContent = fullscreen ? 'Exit fullscreen' : 'Fullscreen';
    fullscreenButton.setAttribute('aria-label', fullscreen ? 'Exit fullscreen map' : 'View map fullscreen');
    map.invalidateSize();
  });

  function update(items, cache, layer, create, refresh) {
    const active = new Set();
    for (const item of items) {
      active.add(item.id);
      if (!cache.has(item.id)) cache.set(item.id, create(item).addTo(layer));
      refresh(cache.get(item.id), item);
    }
    for (const [id, marker] of cache) {
      if (active.has(id)) continue;
      layer.removeLayer(marker);
      cache.delete(id);
    }
  }

  function tooltip(text) {
    const label = document.createElement('span');
    label.textContent = text;
    return label;
  }

  function ambulanceIcon(status) {
    return L.divIcon({ className: `ambulance-marker ambulance-${status.toLowerCase()}`,
      iconSize: [36, 36], iconAnchor: [18, 36],
      html: '<svg viewBox="0 0 36 36" aria-hidden="true"><path class="ambulance-pointer" d="M13 28h10l-5 8z"/>' +
        '<rect class="ambulance-body" x="1" y="3" width="34" height="25" rx="6"/>' +
        '<path fill="white" d="M6 8h16v4h5l4 6v6H5V10zm17 6v5h5l-3-5z"/>' +
        '<path fill="currentColor" d="M11 10h3v3h3v3h-3v3h-3v-3H8v-3h3z"/>' +
        '<circle cx="10" cy="25" r="3" fill="#182a40"/><circle cx="26" cy="25" r="3" fill="#182a40"/></svg>' });
  }

  function updateMap(state) {
    resources = state.resources;
    incidents = state.incidents;
    if (!didInitialFit && resources.length) {
      fitPoints(resources.map(point));
      didInitialFit = true;
    }
    const { simulationMode, mode, guided, lastDecision } = state;
    const presentation = guided?.presentation;
    if (presentation && demoRun !== guided.runId) {
      fitPoints([...resources.map(point), ...guided.input.events.map(e => point(e.incident))]);
      demoRun = guided.runId;
      previousDestinations = new Map();
    }
    if (presentation && demoStep !== `${demoRun}:${guided.stepNumber}`) {
      changedDestinations = new Set(resources.filter(r => previousDestinations.get(r.id) !== r.assignedIncidentId).map(r => r.id));
      previousDestinations = new Map(resources.map(r => [r.id, r.assignedIncidentId]));
      demoStep = `${demoRun}:${guided.stepNumber}`;
    }
    if (!presentation) {
      demoRun = null;
      demoStep = null;
      changedDestinations.clear();
    }
    updateLocationControl(!presentation && simulationMode !== 'automatic' && guided?.phase !== 'setup' && mode !== 'finished');
    const highlighted = guided?.phase === 'review' && lastDecision?.shouldReallocate
      ? lastDecision.candidate.redirectedResourceId : null;
    const incidentById = new Map(incidents.map(incident => [incident.id, incident]));
    const legs = [];
    for (const resource of resources) {
      const incident = incidentById.get(resource.assignedIncidentId);
      if (resource.status === 'EN_ROUTE' && incident) {
        legs.push({ id: resource.id, route: [point(resource), point(incident)] });
      }
    }
    update(legs, markers.lines, lineLayer,
      leg => L.polyline(leg.route, { color: '#2563eb', weight: 3, dashArray: '7 7', interactive: false }),
      (line, leg) => {
        line.setLatLngs(leg.route);
        const changed = leg.id === highlighted || changedDestinations.has(leg.id);
        line.setStyle({ color: changed ? '#dc2626' : '#2563eb', weight: changed ? 4 : 3 });
      });

    const original = presentation && incidentById.get(guided.originalIncidentId);
    if (original) {
      if (!originalHalo) {
        originalHalo = L.circleMarker(point(original), { radius: 13, weight: 3, color: '#b77900', fillOpacity: 0, interactive: false })
          .bindTooltip('Original incident · ' + original.id, { permanent: true, direction: 'bottom', offset: [0, 14], className: 'original-label' })
          .addTo(incidentLayer);
      }
      originalHalo.setLatLng(point(original));
    } else if (originalHalo) {
      incidentLayer.removeLayer(originalHalo);
      originalHalo = null;
    }

    const newIncidents = presentation ? incidents.filter(i => guided.newIncidentIds?.includes(i.id)) : [];
    update(newIncidents, guideMarkers, guideLayer,
      incident => L.circleMarker(point(incident), { radius: 13, weight: 3, color: '#0891b2', fillOpacity: 0, interactive: false })
        .bindTooltip(tooltip('New call · ' + incident.id), { permanent: true, direction: 'bottom', offset: [0, 14], className: 'new-call-label' }),
      (marker, incident) => marker.setLatLng(point(incident)));
    // This historical route is explicitly labelled and kept outside active
    // assignment lines. It never changes the resource's geographical position.
    const change = presentation && guided.reassessment;
    const changedUnit = change && resources.find(r => r.id === change.resourceId);
    const oldTarget = change && incidentById.get(change.beforeId);
    if (change?.changed && oldTarget && changedUnit?.status === 'EN_ROUTE' && changedUnit.assignedIncidentId === change.afterId) {
      const route = [point(change.position), point(oldTarget)];
      if (!previousRoute) previousRoute = L.polyline(route, { color: '#64748b', weight: 2, dashArray: '3 9', interactive: false }).addTo(guideLayer);
      previousRoute.setLatLngs(route);
    } else if (previousRoute) {
      guideLayer.removeLayer(previousRoute);
      previousRoute = null;
    }
    if (presentation) status.textContent = guided.playback
      ? `Following actual engine positions to minute ${guided.playback.target.toFixed(2)}. Playback pauses automatically.`
      : guided.routeChange || 'Gold outline: original incident. Select Play to Next Event to follow the ambulance.';

    update(incidents, markers.incidents, incidentLayer,
      incident => L.circleMarker(point(incident), { radius: 8, weight: 2, color: '#fff' }).bindTooltip(''),
      (marker, incident) => {
        marker.setLatLng(point(incident));
        marker.setStyle({ fillColor: colors[incident.priority], fillOpacity: incident.status === 'COMPLETED' ? 0.35 : 1 });
        marker.setTooltipContent(tooltip(`${incident.id} · ${incident.priority} · ${incident.status.replaceAll('_', ' ')}`));
      });

    update(resources, markers.resources, unitLayer,
      resource => L.marker(point(resource), { icon: ambulanceIcon(resource.status), zIndexOffset: 1000, keyboard: true })
        .bindTooltip('', { permanent: true, direction: 'right', offset: [20, -24], className: 'unit-label' }),
      (marker, resource) => {
        marker.setLatLng(point(resource));
        if (marker.ambulanceStatus !== resource.status) {
          marker.setIcon(ambulanceIcon(resource.status));
          marker.ambulanceStatus = resource.status;
        }
        const assignment = resource.assignedIncidentId ? ` → ${resource.assignedIncidentId}` : '';
        marker.setTooltipContent(tooltip(`${resource.id} · ${resource.status.replaceAll('_', ' ')}${assignment}`));
      });
  };
  updateMap.selectLocation = selectPoint;
  updateMap.clearSelection = () => {
    selectedPoint = null;
    map.removeLayer(pin);
    status.textContent = 'Incident reported. Click the map to choose another location.';
  };
  return updateMap;
}

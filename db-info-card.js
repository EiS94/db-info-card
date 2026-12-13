// DB Info Card - Custom Lovelace Card for Home Assistant
// Only works with DB Info Integration: https://github.com/EiS94/db_info

// Everything inserted into innerHTML goes through this
function esc(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

const SKINS = ["default", "db", "db-compact"];

// The integration sends "Problems" as str(TrainProblem.X)
const PROBLEM_TEXTS = {
  DELAY: "Verspätung",
  CANCELED: "Fällt aus",
  STOP_NOT_APPLICABLE: "Halt entfällt",
  CHANGE_NOT_ACCESSIBLE: "Anschluss gefährdet",
};

// mdi:pin, inline so that its size doesn't depend on ha-icon being loaded
const PIN_ICON = `<svg class="pin-icon" viewBox="0 0 24 24" aria-hidden="true"><path d="M16 12V4h1V2H7v2h1v8l-2 2v2h5.2v6h1.6v-6H18v-2l-2-2z"/></svg>`;

// Pin marker and button, shared by all skins. The marker sits in the collapsed
// row, so it must never make that row taller
const PIN_STYLES = `
        .pin-icon { width: 1em; height: 1em; fill: currentColor; vertical-align: -0.125em; }
        .pin-mark { color: var(--primary-color, #03a9f4); line-height: 0; }
        .pin-btn {
          font: inherit;
          font-size: 0.82rem;
          line-height: 1.35;
          white-space: nowrap;
          color: var(--primary-text-color);
          background: none;
          border: 1px solid var(--divider-color, rgba(127, 127, 127, 0.4));
          border-radius: 12px;
          padding: 2px 10px;
          cursor: pointer;
        }
        .pin-btn:hover { background: rgba(127, 127, 127, 0.16); }
        .pin-btn:disabled { opacity: 0.5; cursor: default; }
        .pin-btn[aria-pressed="true"] .pin-icon { color: var(--primary-color, #03a9f4); }
        /* not reachable by keyboard while the details are closed */
        .detail-wrap:not(.wrap-open) .pin-btn { visibility: hidden; }`;

// The integration sends "Details" as str(list) (Python repr, mostly single
// quotes, double quotes for strings containing an apostrophe). Convert that
// to JSON by re-encoding every string literal instead of blindly swapping quotes.
function pythonLiteralToJson(text) {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === "'" || ch === '"') {
      let str = "";
      i++;
      while (i < text.length && text[i] !== ch) {
        if (text[i] === "\\" && i + 1 < text.length) {
          const n = text[i + 1];
          if (n === "x" || n === "u" || n === "U") {
            const len = n === "x" ? 2 : n === "u" ? 4 : 8;
            str += String.fromCodePoint(parseInt(text.substr(i + 2, len), 16));
            i += 2 + len;
            continue;
          }
          str += { n: "\n", t: "\t", r: "\r" }[n] ?? n;
          i += 2;
          continue;
        }
        str += text[i++];
      }
      if (i >= text.length) throw new Error("Unterminated string");
      out += JSON.stringify(str);
      i++;
      continue;
    }
    const word = /^(None|True|False)\b/.exec(text.slice(i, i + 6));
    if (word && !/\w/.test(text[i - 1] || "")) {
      out += { None: "null", True: "true", False: "false" }[word[1]];
      i += word[1].length;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

class DbInfoCard extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    // Key (name + planned departure) of the expanded connection, so the
    // details stay with the connection when the list shifts
    this._expandedKey = null;
    this._lastStates = null;
    this.shadowRoot.addEventListener("click", (e) => {
      const pin = e.target.closest(".pin-btn");
      if (pin) return this._togglePin(pin);
      const row = e.target.closest(".main-row");
      if (row) this._toggle(row.getAttribute("data-key"));
    });
  }

  setConfig(config) {
    if (!config.entity_prefix) {
      throw new Error("Bitte 'entity_prefix' angeben, z.B. sensor.home_hbf_verbindung_");
    }
    // Optionale Spalten: show_start (default: true), show_problems (default: false), delay_threshold (default: 5), hide_city (default: "")
    // skin: "default" (table), "db" (layout modelled on bahn.de) or
    // "db-compact" (db look, collapsed rows as small as in the table)
    this._config = {
      skin: "default",
      show_start: true,
      show_problems: false,
      show_walk_before: false,
      show_walk_after: false,
      delay_threshold: 5,
      max_connections: 5,
      hide_city: "",
      ...config
    };
    this._lastStates = null;
    // goes through the hass setter, so the sensor snapshot matches the new prefix
    if (this._hass) this.hass = this._hass;
  }

  // hass is set on every state change in Home Assistant -> only re-render
  // when one of our own sensors changed (state objects are replaced on change)
  set hass(hass) {
    this._hass = hass;
    if (!this._config) return;
    const prefix = this._config.entity_prefix;
    const states = Object.keys(hass.states)
      .filter(id => id.startsWith(prefix))
      .map(id => hass.states[id]);
    const pinSensor = this._findPinSensor();
    if (pinSensor) states.push(pinSensor);
    const last = this._lastStates;
    // the default skin picks its status colours by light/dark mode
    const dark = !!(hass.themes && hass.themes.darkMode);
    if (last && dark === this._dark && last.length === states.length && states.every((s, i) => s === last[i])) return;
    this._lastStates = states;
    this._dark = dark;
    this._render();
  }

  _toggle(key) {
    this._expandedKey = this._expandedKey === key ? null : key;
    // Only toggle classes, so the CSS transition can run
    this.shadowRoot.querySelectorAll(".main-row").forEach(row => {
      const open = row.getAttribute("data-key") === this._expandedKey;
      row.querySelector(".expand-cell").textContent = open ? "▴" : "▾";
      row.nextElementSibling.querySelector(".detail-wrap").classList.toggle("wrap-open", open);
    });
  }

  // The sensor with the pinned connection belongs to the same device as the
  // connection sensors. Looked up there and not by name, since entity ids can
  // be renamed. undefined with a db_info version that can't pin yet.
  _findPinSensor() {
    const { entities, states } = this._hass;
    const prefix = this._config.entity_prefix;
    const cache = this._pinCandidates;
    if (!cache || cache.entities !== entities || cache.prefix !== prefix) {
      const all = Object.values(entities || {});
      const own = all.find(e => e.entity_id.startsWith(prefix) && e.device_id);
      const ids = own
        ? all.filter(e => e.device_id === own.device_id && e.entity_id.startsWith("sensor.")).map(e => e.entity_id)
        : [];
      this._pinCandidates = { entities, prefix, ids };
    }
    return this._pinCandidates.ids
      .map(id => states[id])
      .find(state => state && state.attributes.Pinned !== undefined);
  }

  _isPinned(sensor) {
    return sensor.attributes.Pinned === true;
  }

  _pinMark(sensor) {
    return this._isPinned(sensor) ? `<span class="pin-mark" title="Angepinnt">${PIN_ICON}</span>` : "";
  }

  _pinButton(sensor) {
    if (!this._findPinSensor()) return "";
    const pinned = this._isPinned(sensor);
    return `<button type="button" class="pin-btn" data-entity="${esc(sensor.entity_id)}" aria-pressed="${pinned}"
      title="${pinned ? "Nicht mehr anpinnen" : "Bleibt bis zur Ankunft in der Karte und wird weiter aktualisiert"}">${PIN_ICON} ${pinned ? "Lösen" : "Anpinnen"}</button>`;
  }

  async _togglePin(button) {
    const service = button.getAttribute("aria-pressed") === "true" ? "unpin_connection" : "pin_connection";
    button.disabled = true;
    try {
      // On success the pin sensor changes, which renders the card again
      await this._hass.callService("db_info", service, {}, { entity_id: button.dataset.entity });
    } catch (e) {
      // Home Assistant has already shown the error
      console.warn("db-info-card: Anpinnen fehlgeschlagen", e);
    }
    button.disabled = false;
  }

  // Arrival stop and time are part of the key: the same train can show up
  // twice with different stops to get off (e.g. two bus stops near the destination)
  _connectionKey(attr) {
    return [attr.Name, attr.Departure, attr["Departure Time"], attr.Arrival, attr["Arrival Time"]].join("|");
  }

  _parseDetails(details) {
    if (typeof details === "string") {
      try {
        details = JSON.parse(details);
      } catch (e) {
        try {
          details = JSON.parse(pythonLiteralToJson(details));
        } catch (e2) {
          console.warn("db-info-card: Details konnten nicht gelesen werden", e2);
          details = [];
        }
      }
    }
    return Array.isArray(details) ? details : [];
  }

  _problem(raw) {
    if (!raw || raw === "null" || raw === "None") return null;
    const code = String(raw).replace(/^TrainProblem\./, "");
    return { code, text: PROBLEM_TEXTS[code] || String(raw) };
  }

  _icon(name) {
    if (!name) return "🚌";
    // search the whole name: the integration also sends e.g. "Regionalzug RE9"
    if (/\b(ICE|ECE|IC|EC|EN|NJ|RJX?|TGV|FLX)\s*\d|\b(ICE|TGV)\b|Fernzug|Intercity/.test(name)) return "🚄";
    if (/\bU\s*\d|U-Bahn/.test(name)) return "🚇";
    if (/\b(STR|Tram)\b|Straßenbahn|Stadtbahn/i.test(name)) return "🚊";
    if (/\b(RE|RB|IRE|MEX|S)\s*\d|\b(RE|RB|IRE|MEX)\b|S-Bahn|Regionalzug|Regionalexpress|Regionalbahn/.test(name)) return "🚆";
    if (/Fähre|\bF\s*\d/.test(name)) return "⛴️";
    return "🚌";
  }

  _delayClass(delay) {
    return delay >= this._config.delay_threshold ? "delay-late" : "delay-slight";
  }

  // The integration sends "2026-08-19T19:59:00+0200" (offset without colon),
  // which Safari/iOS can't parse -> normalize to "+02:00" first
  _parseDate(isoString) {
    if (!isoString) return null;
    const normalized = String(isoString).replace(/([+-]\d{2})(\d{2})$/, "$1:$2");
    const d = new Date(normalized);
    return isNaN(d.getTime()) ? null : d;
  }

  _formatTime(isoString) {
    const d = this._parseDate(isoString);
    if (!d) return null;
    return d.toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
  }

  _delayMinutes(planned, real) {
    const p = this._parseDate(planned);
    const r = this._parseDate(real);
    if (!p || !r) return 0;
    return Math.round((r - p) / 60000);
  }

  // ---------------------------------------------------------------------
  // Walks to the first and from the last stop (db_info "Walk Before" /
  // "Walk After", "Leave At", "Arrive At Destination"). Shown only with
  // show_walk_before / show_walk_after and a db_info that sends them.
  // ---------------------------------------------------------------------

  // {minutes, meters} of the walk, or null if it is hidden or there is none
  _walk(attr, which) {
    if (!this._config[which === "before" ? "show_walk_before" : "show_walk_after"]) return null;
    const minutes = Number(attr[which === "before" ? "Walk Before" : "Walk After"]);
    if (!(minutes > 0)) return null;
    const meters = Number(attr[which === "before" ? "Walk Before Distance" : "Walk After Distance"]);
    return { minutes, meters: meters > 0 ? meters : null };
  }

  _walkText(walk) {
    const parts = [`${walk.minutes}&nbsp;min`];
    if (walk.meters) {
      parts.push(walk.meters >= 1000
        ? `${(walk.meters / 1000).toLocaleString("de-DE", { maximumFractionDigits: 1 })}&nbsp;km`
        : `${walk.meters}&nbsp;m`);
    }
    return `🚶 Fußweg · ${parts.join(" · ")}`;
  }

  _shift(isoString, ms) {
    const d = this._parseDate(isoString);
    return d ? new Date(d.getTime() + ms).toISOString() : null;
  }

  _formatDuration(ms) {
    if (!(ms >= 0)) return "";
    const total = Math.round(ms / 60000);
    const h = Math.floor(total / 60);
    return h > 0 ? `${h}h ${total % 60}min` : `${total}min`;
  }

  // Departure, arrival and duration of a connection, door to door for the
  // walks that are shown. Planned and realtime values move by the same
  // amount, so the delay colours stay those of the vehicle.
  _times(attr) {
    const t = {
      depPlanned: attr["Departure Time"], depReal: attr["Departure Time Real"],
      arrPlanned: attr["Arrival Time"], arrReal: attr["Arrival Time Real"],
      duration: attr.Duration,
    };
    let shifted = false;
    const leave = this._walk(attr, "before") && this._parseDate(attr["Leave At"]);
    const dep = this._parseDate(t.depReal) || this._parseDate(t.depPlanned);
    if (leave && dep) {
      const lead = leave - dep;
      t.depPlanned = this._shift(t.depPlanned, lead);
      t.depReal = this._shift(t.depReal, lead);
      shifted = true;
    }
    const reach = this._walk(attr, "after") && this._parseDate(attr["Arrive At Destination"]);
    const arr = this._parseDate(t.arrReal) || this._parseDate(t.arrPlanned);
    if (reach && arr) {
      const lag = reach - arr;
      t.arrPlanned = this._shift(t.arrPlanned, lag);
      t.arrReal = this._shift(t.arrReal, lag);
      shifted = true;
    }
    if (shifted) {
      const from = this._parseDate(t.depReal) || this._parseDate(t.depPlanned);
      const to = this._parseDate(t.arrReal) || this._parseDate(t.arrPlanned);
      t.duration = from && to ? this._formatDuration(to - from) : t.duration;
    }
    return t;
  }

  _renderTimeCell(planned, real, threshold) {
    const pt = this._formatTime(planned);
    const rt = this._formatTime(real);
    const delay = this._delayMinutes(planned, real);

    // No estimated data -> show nothing
    if (!pt) return `<span class="t-none">–</span>`;

    // no realtime data -> estimated data in default font color
    if (!rt) {
      return `<span>${pt}</span>`;
    }

    // realtime data available: check delay
    if (delay >= threshold) {
      return `<span class="t-planned">${pt}</span><span class="t-real t-late">${rt}</span>`;
    } else if (pt === rt) {
      return `<span class="t-ontime">${pt}</span>`;
    } else {
      return `<span class="t-planned">${pt}</span><span class="t-real t-ontime">${rt}</span>`;
    }
  }

  _getSensors() {
    const prefix = this._config.entity_prefix;
    const sensors = [];
    this._prefixFound = false;
    for (const entityId of Object.keys(this._hass.states)) {
      if (!entityId.startsWith(prefix)) continue;
      this._prefixFound = true;
      const sensor = this._hass.states[entityId];
      // Sensors without a connection (state "unknown", no attributes) are skipped
      if (!this._departureTimestamp(sensor)) continue;
      sensors.push(sensor);
    }
    // Comparator must never return NaN, otherwise the sort order is undefined
    // (an empty sensor used to push connection 1 to the end of the list)
    sensors.sort((a, b) =>
      (this._departureTimestamp(a) - this._departureTimestamp(b)) ||
      a.entity_id.localeCompare(b.entity_id, undefined, { numeric: true })
    );
    const max = parseInt(this._config.max_connections) || 5;
    // The pinned connection comes first and takes the place of another one:
    // the card must not grow beyond max_connections
    const pin = this._findPinSensor();
    if (!pin || !this._isPinned(pin) || !this._departureTimestamp(pin)) return sensors.slice(0, max);
    const pinKey = this._connectionKey(pin.attributes);
    const others = sensors.filter(s => this._connectionKey(s.attributes) !== pinKey);
    return [pin, ...others].slice(0, max);
  }

  _departureTimestamp(sensor) {
    const attr = sensor.attributes || {};
    const d = this._parseDate(attr["Departure Time Real"]) || this._parseDate(attr["Departure Time"]);
    return d ? d.getTime() : null;
  }

  // Realtime messages of a leg (db_info sends them as "Notes" in the details)
  _notes(seg) {
    return Array.isArray(seg.Notes)
      ? seg.Notes.filter(n => typeof n === "string" && n.trim())
      : [];
  }

  _renderSegment(seg) {
    if (seg.Name === "Fußweg") {
      return `
        <tr class="segment-walk-row">
          <td colspan="4" class="segment-walk-cell">🚶 Fußweg</td>
        </tr>`;
    }

    const depDelay = this._delayMinutes(seg["Departure Time"], seg["Departure Time Real"]);

    const depBadge = depDelay > 0
      ? `<span class="delay-badge ${this._delayClass(depDelay)}">+${depDelay} Min</span>`
      : "";

    const platformDep = seg["Departure Platform"]
      ? `<span class="platform">Gl.&nbsp;${esc(seg["Departure Platform"])}</span>` : "";
    const platformArr = seg["Arrival Platform"]
      ? `<span class="platform">Gl.&nbsp;${esc(seg["Arrival Platform"])}</span>` : "";

    // Train destination as shown on the platform display (db_info >= PR 29).
    // Skipped when it is the stop where you get off anyway.
    const dir = String(seg["Departure Direction"] || "").trim();
    const sameAsArrival = dir.toLowerCase() === String(seg.Arrival || "").trim().toLowerCase();
    const direction = dir && !sameAsArrival
      ? ` <span class="segment-direction">→&nbsp;${esc(dir)}</span>` : "";

    return `
      <tr class="segment-header-row">
        <td colspan="4" class="segment-name-cell">
          ${this._icon(seg.Name)} <strong>${esc(seg.Name || "–")}</strong>${direction}${depBadge ? "&nbsp;" + depBadge : ""}
        </td>
      </tr>
      <tr class="segment-stop-row">
        <td class="stop-label">Ab</td>
        <td class="stop-name">${esc(seg.Departure || "–")}</td>
        <td class="stop-time">${this._renderTimeCell(seg["Departure Time"], seg["Departure Time Real"], this._config.delay_threshold)}</td>
        <td class="stop-platform">${platformDep}</td>
      </tr>
      <tr class="segment-stop-row">
        <td class="stop-label">An</td>
        <td class="stop-name">${esc(seg.Arrival || "–")}</td>
        <td class="stop-time">${this._renderTimeCell(seg["Arrival Time"], seg["Arrival Time Real"], this._config.delay_threshold)}</td>
        <td class="stop-platform">${platformArr}</td>
      </tr>
      ${this._notes(seg).map(note => `
      <tr class="segment-note-row">
        <td></td>
        <td colspan="3" class="segment-note">${esc(note)}</td>
      </tr>`).join("")}`;
  }

  // hide_city accepts a comma-separated string ("Stuttgart, S-Feuerbach") or a YAML list
  _hideCities() {
    const raw = this._config.hide_city;
    const list = Array.isArray(raw) ? raw : String(raw || "").split(",");
    return list
      .map(c => String(c).trim().replace(/[\s,\-–\/]+$/, ""))
      .filter(c => c)
      // longest first, so "Darmstadt-Wixhausen" wins over "Darmstadt"
      .sort((a, b) => b.length - a.length);
  }

  _formatStart(departure) {
    if (!departure) return "–";
    // separators between city and stop name: "Darmstadt-Wixhausen", "Würzburg Hbf",
    // "Letzter Hieb, Würzburg", "Hbf (Würzburg)"
    const sep = "[\\s,\\-–\\/]+";
    for (const city of this._hideCities()) {
      const escaped = city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const result = departure
        .replace(new RegExp("^" + escaped + sep, "i"), "")
        .replace(new RegExp("(?:" + sep + escaped + "|\\s*\\(" + escaped + "\\))\\s*$", "i"), "")
        .trim();
      if (result && result !== departure) return result;
    }
    return departure;
  }

  // ---------------------------------------------------------------------
  // Skin "db": layout modelled on the connection list of bahn.de
  // ---------------------------------------------------------------------

  // Planned time, with the realtime value below it (green/red) if available
  _dbTime(planned, real, canceled) {
    const pt = this._formatTime(planned);
    if (!pt) return `<span class="db-t db-muted">–</span>`;
    if (canceled) return `<span class="db-t db-strike">${pt}</span>`;
    const rt = this._formatTime(real);
    if (!rt) return `<span class="db-t">${pt}</span>`;
    const late = this._delayMinutes(planned, real) >= this._config.delay_threshold;
    return `<span class="db-t">${pt}</span><span class="db-rt ${late ? "db-late" : "db-ontime"}">${rt}</span>`;
  }

  _segmentMinutes(seg) {
    const dep = this._parseDate(seg["Departure Time Real"]) || this._parseDate(seg["Departure Time"]);
    const arr = this._parseDate(seg["Arrival Time Real"]) || this._parseDate(seg["Arrival Time"]);
    if (!dep || !arr) return null;
    return Math.round((arr - dep) / 60000);
  }

  // Product class of a train name, used for the bahn.de colour coding.
  // Unknown names get no class and keep the neutral grey.
  _productClass(name) {
    if (!name) return "";
    // rail replacement service is named after its line, e.g. "Bus RE54"
    if (/^\s*Bus\b/i.test(name)) return "db-p-bus";
    if (/\b(ICE|ECE|TGV|RJX?|NJ|EN|FLX)\b|\b(ICE|ECE|TGV|RJX?|NJ|EN|FLX)\s*\d|Fernzug|Intercity-?Express/.test(name)) return "db-p-ice";
    if (/\b(IC|EC)\b|\b(IC|EC)\s*\d|Intercity|Eurocity/.test(name)) return "db-p-ic";
    if (/\bS\s*\d|S-Bahn/.test(name)) return "db-p-s";
    if (/\bU\s*\d|U-Bahn/.test(name)) return "db-p-u";
    if (/\b(STR|Tram)\b|Straßenbahn|Stadtbahn/i.test(name)) return "db-p-tram";
    if (/\b(RE|RB|IRE|MEX)\s*\d|\b(RE|RB|IRE|MEX)\b|Regionalzug|Regionalexpress|Regionalbahn/.test(name)) return "db-p-regio";
    if (/Fähre|Schiff|\bF\s*\d/.test(name)) return "db-p-ferry";
    if (/\b(AST|Taxi|Rufbus|Ruftaxi)\b/i.test(name)) return "db-p-taxi";
    if (/bus|\bSEV\b|^\s*\d+\s*$/i.test(name)) return "db-p-bus";
    return "";
  }

  // Drops a walk between two legs that arrive and leave at the same stop
  // (e.g. a platform change at Würzburg Hbf): the transfer row says enough
  _dropStationWalks(details) {
    const stop = name => String(name || "").trim().toLowerCase();
    return details.filter((seg, i) => {
      if (seg.Name !== "Fußweg") return true;
      const prev = details[i - 1], next = details[i + 1];
      if (!prev || !next || prev.Name === "Fußweg" || next.Name === "Fußweg") return true;
      return !stop(prev.Arrival) || stop(prev.Arrival) !== stop(next.Departure);
    });
  }

  // Bar with one block per leg, width proportional to its duration
  _dbProductBar(details, attr = {}) {
    const walk = `<span class="db-bar-walk" title="Fußweg">🚶</span>`;
    const parts = details.map(seg => {
      if (seg.Name === "Fußweg") return `<span class="db-bar-walk" title="Fußweg">🚶</span>`;
      const grow = Math.max(this._segmentMinutes(seg) || 1, 1);
      // "RE54 (32884)" -> "RE54": the train number only costs space in the bar
      const label = String(seg.Name || "–").replace(/\s*\(\d+\)\s*$/, "");
      return `<span class="db-bar-leg ${this._productClass(seg.Name)}" style="flex-grow:${grow}" title="${esc(seg.Name || "")}">${esc(label)}</span>`;
    });
    if (parts.length && this._walk(attr, "before") && details[0].Name !== "Fußweg") parts.unshift(walk);
    if (parts.length && this._walk(attr, "after") && details[details.length - 1].Name !== "Fußweg") parts.push(walk);
    return parts.length ? `<div class="db-bar">${parts.join("")}</div>` : "";
  }

  _dbPlatform(platform) {
    return platform ? `<span class="db-platform">Gl.&nbsp;${esc(platform)}</span>` : "";
  }

  _dbTrainRows(seg) {
    const dir = String(seg["Departure Direction"] || "").trim();
    const sameAsArrival = dir.toLowerCase() === String(seg.Arrival || "").trim().toLowerCase();
    const direction = dir && !sameAsArrival ? `<span class="db-direction">→&nbsp;${esc(dir)}</span>` : "";
    const mins = this._segmentMinutes(seg);
    const stop = (pos, name, planned, real, platform) => `
      <div class="db-row db-stop db-stop-${pos}">
        <div class="db-time">${this._dbTime(planned, real, false)}</div>
        <div class="db-rail"></div>
        <div class="db-station">${esc(name || "–")}</div>
        <div class="db-plat">${this._dbPlatform(platform)}</div>
      </div>`;
    return `
      ${stop("dep", seg.Departure, seg["Departure Time"], seg["Departure Time Real"], seg["Departure Platform"])}
      <div class="db-row db-leg">
        <div class="db-time">${mins > 0 ? `<span class="db-legdur">${mins}&nbsp;min</span>` : ""}</div>
        <div class="db-rail"></div>
        <div class="db-leginfo">
          <span class="db-chip ${this._productClass(seg.Name)}">${esc(seg.Name || "–")}</span>${direction}
          ${this._notes(seg).map(note => `<div class="db-note">${esc(note)}</div>`).join("")}
        </div>
        <div class="db-plat"></div>
      </div>
      ${stop("arr", seg.Arrival, seg["Arrival Time"], seg["Arrival Time Real"], seg["Arrival Platform"])}`;
  }

  _dbTransferRow(prev, next, walk) {
    let mins = null;
    if (prev && next) {
      const arr = this._parseDate(prev["Arrival Time Real"]) || this._parseDate(prev["Arrival Time"]);
      const dep = this._parseDate(next["Departure Time Real"]) || this._parseDate(next["Departure Time"]);
      if (arr && dep && dep >= arr) mins = Math.round((dep - arr) / 60000);
    }
    const label = walk ? "🚶 Fußweg" : "Umstieg";
    return `
      <div class="db-row db-transfer">
        <div class="db-time"></div>
        <div class="db-rail"></div>
        <div class="db-transfer-text">${label}${mins !== null ? ` · ${mins}&nbsp;min Umstiegszeit` : ""}</div>
        <div class="db-plat"></div>
      </div>`;
  }

  // leave: time to set off (first walk), reach: arrival at the destination (last walk)
  _dbWalkRow(walk, leave, reach) {
    const until = this._formatTime(reach);
    return `
      <div class="db-row db-transfer db-walk">
        <div class="db-time">${leave ? `<span class="db-t">${this._formatTime(leave)}</span>` : ""}</div>
        <div class="db-rail"></div>
        <div class="db-transfer-text">${this._walkText(walk)}${until ? ` · an&nbsp;${until}` : ""}</div>
        <div class="db-plat"></div>
      </div>`;
  }

  _dbTimeline(details, attr = {}) {
    const before = this._walk(attr, "before");
    const after = this._walk(attr, "after");
    return (before ? this._dbWalkRow(before, attr["Leave At"]) : "")
      + this._dbLegs(details)
      + (after ? this._dbWalkRow(after, null, attr["Arrive At Destination"]) : "");
  }

  _dbLegs(details) {
    const out = [];
    let prev = null;
    let walk = false;
    for (const seg of details) {
      if (seg.Name === "Fußweg") { walk = true; continue; }
      if (prev || walk) out.push(this._dbTransferRow(prev, seg, walk));
      out.push(this._dbTrainRows(seg));
      prev = seg;
      walk = false;
    }
    if (walk) out.push(this._dbTransferRow(prev, null, true));
    return out.join("");
  }

  // One-line variant for the compact skin: like the default skin, the realtime
  // value replaces the planned time instead of being stacked below it
  _dbCompactTime(planned, real, canceled) {
    const pt = this._formatTime(planned);
    if (!pt) return `<span class="db-t db-muted">–</span>`;
    if (canceled) return `<span class="db-t db-strike">${pt}</span>`;
    const rt = this._formatTime(real);
    if (!rt) return `<span class="db-t">${pt}</span>`;
    if (pt === rt) return `<span class="db-t db-ontime">${pt}</span>`;
    const late = this._delayMinutes(planned, real) >= this._config.delay_threshold;
    return `<span class="dbc-planned">${pt}</span><span class="db-t ${late ? "db-late" : "db-ontime"}">${rt}</span>`;
  }

  // compact: collapsed rows are as tall as those of the default skin
  _renderDbSkin(sensors, compact = false) {
    const title = this._config.title || "";

    const rowsHtml = sensors.map(sensor => {
      const attr = sensor.attributes;
      const key = this._connectionKey(attr);
      const isExpanded = this._expandedKey === key;
      const details = this._dropStationWalks(this._parseDetails(attr.Details || []));
      const problem = this._problem(attr.Problems);
      const canceled = !!problem && problem.code === "CANCELED";
      const firstTrain = details.find(seg => seg.Name !== "Fußweg");

      const times = this._times(attr);
      const transfers = attr.Transfers !== undefined && attr.Transfers !== null
        ? `${esc(attr.Transfers)}&nbsp;${Number(attr.Transfers) === 1 ? "Umstieg" : "Umstiege"}` : "";
      const meta = [times.duration ? esc(times.duration) : "", transfers].filter(Boolean).join(`<span class="db-sep">|</span>`);

      const start = this._config.show_start
        ? `<span class="db-start">${esc(this._formatStart(attr.Departure))}</span>${this._dbPlatform(firstTrain && firstTrain["Departure Platform"])}`
        : "";
      // a cancellation is always shown, other warnings only with show_problems
      const notice = problem && (canceled || this._config.show_problems)
        ? `<div class="db-notice${canceled ? " db-notice-error" : ""}">${esc(problem.text)}</div>` : "";
      const detailNotice = problem && !canceled && !this._config.show_problems
        ? `<div class="db-notice db-notice-detail">${esc(problem.text)}</div>` : "";

      if (compact) {
        const warn = problem && (canceled || this._config.show_problems)
          ? `<span class="dbc-warn${canceled ? " db-notice-error" : ""}" title="${esc(problem.text)}">⚠</span>` : "";
        return `
        <div class="db-conn${canceled ? " db-canceled" : ""}">
          <div class="main-row db-head dbc-head" data-key="${esc(key)}">
            ${this._pinMark(sensor)}
            ${this._config.show_start ? `<div class="dbc-start">${esc(this._formatStart(attr.Departure))}</div>` : ""}
            <div class="dbc-times">
              <span class="db-tcol">${this._dbCompactTime(times.depPlanned, times.depReal, canceled)}</span>
              <span class="db-dash">–</span>
              <span class="db-tcol">${this._dbCompactTime(times.arrPlanned, times.arrReal, canceled)}</span>
            </div>
            ${this._dbProductBar(details, attr) || `<div class="db-bar"></div>`}
            ${times.duration ? `<div class="dbc-dur">${esc(times.duration)}</div>` : ""}
            ${warn}
            <div class="expand-cell">${isExpanded ? "▴" : "▾"}</div>
          </div>
          <div class="db-detail">
            <div class="detail-wrap${isExpanded ? " wrap-open" : ""}">
              <div class="detail-inner">
                <div class="db-timeline">
                  <div class="dbc-meta"><span>${meta}</span>${this._pinButton(sensor)}</div>
                  ${problem ? `<div class="db-notice db-notice-detail${canceled ? " db-notice-error" : ""}">${esc(problem.text)}</div>` : ""}
                  ${this._dbTimeline(details, attr)}
                </div>
              </div>
            </div>
          </div>
        </div>`;
      }

      return `
        <div class="db-conn${canceled ? " db-canceled" : ""}">
          <div class="main-row db-head" data-key="${esc(key)}">
            ${this._pinMark(sensor)}
            <div class="db-head-top">
              <div class="db-times">
                <span class="db-tcol">${this._dbTime(times.depPlanned, times.depReal, canceled)}</span>
                <span class="db-dash">–</span>
                <span class="db-tcol">${this._dbTime(times.arrPlanned, times.arrReal, canceled)}</span>
              </div>
              <div class="db-meta">${meta}</div>
            </div>
            ${this._dbProductBar(details, attr)}
            ${notice}
            <div class="db-head-bottom">
              <div class="db-from">${start}</div>
              <div class="db-more">Details <span class="expand-cell">${isExpanded ? "▴" : "▾"}</span></div>
            </div>
          </div>
          <div class="db-detail">
            <div class="detail-wrap${isExpanded ? " wrap-open" : ""}">
              <div class="detail-inner">
                <div class="db-timeline">
                  <div class="db-actions">${this._pinButton(sensor)}</div>
                  ${detailNotice}
                  ${this._dbTimeline(details, attr)}
                </div>
              </div>
            </div>
          </div>
        </div>`;
    }).join("");

    const emptyHtml = sensors.length === 0
      ? `<div class="db-empty">${this._emptyText()}</div>` : "";

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
${PIN_STYLES}

        .db {
          --db-red: var(--db-info-red, #ec0016);
          --db-ontime: var(--db-info-ontime-color, #408335);
          --db-late: var(--db-info-late-color, #ec0016);
          --db-text: var(--primary-text-color, #282d37);
          --db-muted: var(--secondary-text-color, #646973);
          --db-line: var(--divider-color, #d7dce1);
          --db-fill: rgba(135, 140, 150, 0.22);
          --db-card: var(--ha-card-background, var(--card-background-color, #fff));
          color: var(--db-text);
          padding: 0 16px 4px 16px;
          line-height: 1.35;
        }
        .db-muted { color: var(--db-muted); }

        .db-conn { border-top: 1px solid var(--db-line); }
        .db-conn:first-child { border-top: none; }

        .db-head { position: relative; padding: 12px 0 10px 0; cursor: pointer; }
        /* in the card's left padding, so it takes no space from the row */
        .db-head .pin-mark { position: absolute; left: -14px; top: 16px; font-size: 12px; }
        .dbc-head .pin-mark { top: calc(50% - 6px); }

        .db-head-top {
          display: flex;
          justify-content: space-between;
          align-items: flex-start;
          gap: 12px;
        }
        .db-times { display: flex; align-items: flex-start; gap: 6px; }
        .db-tcol { display: flex; flex-direction: column; }
        .db-t { font-weight: 700; font-variant-numeric: tabular-nums; }
        .db-times .db-t, .db-dash { font-size: 1.25em; line-height: 1.2; }
        .db-dash { color: var(--db-text); }
        .db-rt { font-size: 0.85em; font-weight: 700; font-variant-numeric: tabular-nums; }
        .db-ontime { color: var(--db-ontime); }
        .db-late { color: var(--db-late); }
        .db-strike { text-decoration: line-through; color: var(--db-muted); }

        .db-meta {
          color: var(--db-muted);
          font-size: 0.9em;
          white-space: nowrap;
          padding-top: 0.25em;
        }
        .db-sep { margin: 0 0.5em; color: var(--db-line); }

        /* Product bar */
        .db-bar { display: flex; gap: 3px; margin-top: 10px; }
        .db-bar-leg {
          flex: 1 1 0;
          min-width: max-content;
          background: var(--db-fill);
          border-radius: 4px;
          padding: 3px 8px;
          font-size: 0.8em;
          font-weight: 700;
          text-align: center;
          white-space: nowrap;
        }
        .db-bar-walk {
          flex: 0 0 auto;
          padding: 3px 2px;
          font-size: 0.8em;
          border-bottom: 2px dotted var(--db-muted);
        }
        .db-canceled .db-bar-leg { text-decoration: line-through; opacity: 0.55; }

        /* Product colours as on bahn.de. The faint outline keeps the dark
           long-distance blocks visible on dark themes. */
        .db [class*="db-p-"] {
          background: var(--db-p);
          color: #fff;
          box-shadow: inset 0 0 0 1px rgba(255, 255, 255, 0.16);
        }
        .db-p-ice   { --db-p: #282d37; }
        .db-p-ic    { --db-p: #646973; }
        .db-p-regio { --db-p: #878c96; }
        .db-p-s     { --db-p: #408335; }
        .db-p-u     { --db-p: #1455c0; }
        .db-p-tram  { --db-p: #a9455d; }
        .db-p-bus   { --db-p: #814997; }
        .db-p-ferry { --db-p: #309fd1; }
        .db .db-p-taxi { --db-p: #ffd800; color: #282d37; }

        .db-notice {
          margin-top: 8px;
          font-size: 0.85em;
          font-weight: 700;
          color: var(--warning-color, #c75f00);
        }
        .db-notice::before { content: "⚠ "; }
        .db-notice-error { color: var(--db-red); }
        .db-notice-detail { margin: 0 0 10px 0; }

        .db-head-bottom {
          display: flex;
          justify-content: space-between;
          align-items: baseline;
          gap: 12px;
          margin-top: 8px;
          font-size: 0.9em;
        }
        .db-from { color: var(--db-muted); min-width: 0; }
        .db-start { margin-right: 8px; }
        .db-more { color: var(--db-text); font-weight: 700; white-space: nowrap; }
        .db-head:hover .db-more { color: var(--db-red); }
        .expand-cell { font-size: 0.85em; }

        .db-platform { white-space: nowrap; color: var(--db-muted); }

        /* Detail expansion */
        .detail-wrap {
          display: grid;
          grid-template-rows: 0fr;
          transition: grid-template-rows 0.25s ease;
        }
        .detail-wrap.wrap-open { grid-template-rows: 1fr; }
        .detail-inner { overflow: hidden; }

        /* Timeline */
        .db-timeline { padding: 4px 0 14px 0; font-size: 0.92em; }
        .db-row {
          display: grid;
          grid-template-columns: 3.3em 22px minmax(0, 1fr) auto;
          column-gap: 8px;
        }
        .db-time { display: flex; flex-direction: column; align-items: flex-end; }
        .db-station { font-weight: 700; }
        .db-plat { text-align: right; }

        .db-rail { position: relative; }
        .db-rail::before {
          content: "";
          position: absolute;
          left: 50%;
          top: 0;
          bottom: 0;
          width: 4px;
          margin-left: -2px;
          background: var(--db-text);
        }
        .db-stop .db-rail::after {
          content: "";
          position: absolute;
          left: 50%;
          top: 0.675em;
          width: 8px;
          height: 8px;
          margin: -7px 0 0 -7px;
          border: 3px solid var(--db-text);
          border-radius: 50%;
          background: var(--db-card);
        }
        .db-stop-dep .db-rail::before { top: 0.675em; }
        .db-stop-arr .db-rail::before { bottom: auto; height: 0.675em; }

        .db-leg { min-height: 2.6em; }
        .db-leginfo { align-self: center; padding: 8px 0; }
        .db-legdur { align-self: flex-end; margin: auto 0; color: var(--db-muted); font-size: 0.85em; }
        .db-chip {
          display: inline-block;
          background: var(--db-fill);
          border-radius: 4px;
          padding: 1px 8px;
          font-size: 0.88em;
          font-weight: 700;
          margin-right: 6px;
          white-space: nowrap;
        }
        .db-direction { color: var(--db-muted); }
        .db-note {
          margin-top: 4px;
          font-size: 0.88em;
          color: var(--warning-color, #c75f00);
        }

        .db-transfer .db-rail::before {
          width: 0;
          margin-left: -2px;
          background: none;
          border-left: 4px dotted var(--db-muted);
        }
        .db-transfer-text { color: var(--db-muted); font-size: 0.9em; padding: 10px 0; }

        .db-actions { text-align: right; }
        .db-actions:empty { display: none; }

        .db-empty { padding: 16px 0; text-align: center; color: var(--db-muted); }

        /* Compact variant: one line per connection */
        .db-compact { container-type: inline-size; padding: 4px 16px; }
        .dbc-head {
          display: flex;
          align-items: center;
          gap: 10px;
          padding: 0.5em 0;
        }
        .dbc-start {
          flex: 0 1 22%;
          min-width: 0;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .dbc-times { display: flex; align-items: flex-end; gap: 4px; flex: 0 0 auto; }
        .dbc-times .db-tcol { align-items: center; }
        .dbc-planned {
          color: var(--db-muted);
          text-decoration: line-through;
          font-size: 0.85em;
          line-height: 1.3;
          font-variant-numeric: tabular-nums;
        }
        .dbc-times .db-t { line-height: 1.3; }
        .dbc-head .db-bar { flex: 1 1 0; min-width: 0; margin-top: 0; }
        .dbc-head .db-bar-leg {
          min-width: 0;
          padding: 2px 6px;
          overflow: hidden;
          text-overflow: ellipsis;
        }
        .dbc-dur { flex: 0 0 auto; color: var(--db-muted); font-size: 0.9em; white-space: nowrap; }
        .dbc-warn { flex: 0 0 auto; color: var(--warning-color, #c75f00); }
        .dbc-warn.db-notice-error { color: var(--db-red); }
        .dbc-head .expand-cell { flex: 0 0 auto; color: var(--db-muted); }
        .dbc-meta {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 8px;
          color: var(--db-muted);
          font-size: 0.95em;
          margin: 0 0 10px 0;
        }
        @container (max-width: 400px) {
          .dbc-dur { display: none; }
        }
        @container (max-width: 330px) {
          .dbc-start { display: none; }
        }
      </style>

      <ha-card${title ? ` header="${esc(title)}"` : ""}>
        <div class="db${compact ? " db-compact" : ""}">
          ${emptyHtml}
          ${rowsHtml}
        </div>
      </ha-card>
    `;
  }

  _emptyText() {
    return this._prefixFound
      ? "Aktuell keine Verbindungen verfügbar."
      : `Keine Sensoren gefunden für Prefix: <code>${esc(this._config.entity_prefix)}</code>`;
  }

  _render() {
    if (!this._hass || !this._config) return;

    const sensors = this._getSensors();
    if (this._config.skin === "db") return this._renderDbSkin(sensors);
    if (this._config.skin === "db-compact") return this._renderDbSkin(sensors, true);

    const title = this._config.title || "";
    const showStart = this._config.show_start;
    const threshold = this._config.delay_threshold;

    const rowsHtml = sensors.map((sensor, idx) => {
      const attr = sensor.attributes;
      const key = this._connectionKey(attr);
      const isExpanded = this._expandedKey === key;
      const isOdd = idx % 2 !== 0;

      const details = this._parseDetails(attr.Details || []);
      const problem = this._problem(attr.Problems);
      const canceled = problem && problem.code === "CANCELED";

      const depDelay = this._delayMinutes(attr["Departure Time"], attr["Departure Time Real"]);

      const times = this._times(attr);
      const walkRow = (walk) => walk ? `
        <tr class="segment-walk-row">
          <td colspan="4" class="segment-walk-cell">${this._walkText(walk)}</td>
        </tr>` : "";
      const segmentsHtml = walkRow(this._walk(attr, "before"))
        + details.map(seg => this._renderSegment(seg)).join("")
        + walkRow(this._walk(attr, "after"));

      const summaryHtml = `
        <tr class="detail-summary-row">
          <td colspan="4">
            <span class="summary-pill">⏱ ${esc(times.duration || "–")}</span>
            <span class="summary-pill">🔁 ${esc(attr.Transfers !== undefined ? attr.Transfers : "–")} ${Number(attr.Transfers) === 1 ? "Umstieg" : "Umstiege"}</span>
            ${depDelay > 0 ? `<span class="summary-pill ${this._delayClass(depDelay)}">+${depDelay} Min Verspätung</span>` : ""}
            ${problem ? `<span class="summary-pill problem-pill">⚠️ ${esc(problem.text)}</span>` : ""}
            ${this._pinButton(sensor)}
          </td>
        </tr>`;

      const bgStyle = isOdd ? "background-color:var(--dbi-row-alt);" : "";

      return `
        <tr class="main-row${canceled ? " canceled" : ""}" data-key="${esc(key)}" style="${bgStyle}cursor:pointer;">
          ${showStart ? `<td class="left">${esc(this._formatStart(attr.Departure))}</td>` : ""}
          <td class="left">
            <span class="conn-name">${esc(attr.Name || "–")}</span>
            ${problem && this._config.show_problems ? `<span class="problem-tag">${esc(problem.text)}</span>` : ""}
          </td>
          <td class="center time-cell">${this._renderTimeCell(times.depPlanned, times.depReal, threshold)}</td>
          <td class="center time-cell">${this._renderTimeCell(times.arrPlanned, times.arrReal, threshold)}</td>
          <td class="center expand-td">${this._pinMark(sensor)}<span class="expand-cell">${isExpanded ? "▴" : "▾"}</span></td>
        </tr>
        <tr class="detail-row" style="${bgStyle}">
          <td colspan="5" class="detail-td">
            <div class="detail-wrap${isExpanded ? " wrap-open" : ""}">
              <div class="detail-inner">
                <table class="detail-table">
                  <tbody>
                    ${summaryHtml}
                    <tr class="detail-divider"><td colspan="4"></td></tr>
                    ${segmentsHtml}
                  </tbody>
                </table>
              </div>
            </div>
          </td>
        </tr>`;
    }).join("");

    const emptyText = this._emptyText();
    const emptyHtml = sensors.length === 0
      ? `<tr><td colspan="5" style="padding:16px;text-align:center;color:var(--secondary-text-color)">
           ${emptyText}
         </td></tr>`
      : "";

    this.shadowRoot.innerHTML = `
      <style>
        :host { display: block; }
${PIN_STYLES}

        /* padding on a border-collapse table has no effect -> wrapper */
        .card-wrap {
          overflow: auto;
          padding: 8px;
          /* Rows sit on the card background; the zebra stripe is a translucent
             overlay, so it works on any light or dark theme */
          --dbi-row-alt: var(--db-info-row-alternative-color, rgba(127, 127, 127, 0.1));
          --dbi-ontime: var(--db-info-ontime-color, #2e7d32);
          --dbi-late: var(--db-info-late-color, #d32f2f);
          --dbi-warn: var(--warning-color, #c75f00);
        }
        /* brighter status colours for readable contrast on dark cards */
        .card-wrap.dark {
          --dbi-ontime: var(--db-info-ontime-color, #66bb6a);
          --dbi-late: var(--db-info-late-color, #ff6b61);
          --dbi-warn: var(--warning-color, #ffa726);
        }

        .t-none { color: var(--secondary-text-color); }
        .t-planned, .t-real { display: block; line-height: 1.3; }
        .t-planned {
          color: var(--secondary-text-color);
          text-decoration: line-through;
          font-size: 0.85em;
        }
        .t-ontime { color: var(--dbi-ontime); }
        .t-late { color: var(--dbi-late); }

        table.main-table {
          width: 100%;
          border-collapse: collapse;
        }

        .main-row.canceled .conn-name {
          text-decoration: line-through;
          color: var(--dbi-late);
        }
        .problem-tag {
          display: block;
          font-size: 0.75em;
          color: var(--dbi-warn);
        }
        .main-row.canceled .problem-tag { color: var(--dbi-late); }
        /* no green "on time" for a cancelled connection */
        .main-row.canceled .time-cell span {
          color: var(--secondary-text-color) !important;
          text-decoration: line-through;
        }

        thead th {
          height: 1em;
          padding-left: 0.5em;
          padding-right: 0.5em;
          text-align: left;
          color: var(--primary-text-color);
        }
        thead th.center { text-align: center; }

        tr td {
          padding: 0.5em;
          position: relative;
          overflow: hidden;
          color: var(--primary-text-color);
        }

        td.left   { text-align: left; }
        td.center { text-align: center; }

        .main-row:hover td { background: rgba(127, 127, 127, 0.08); }

        .expand-td { font-size: 0.85em; width: 1.5em; }
        .expand-cell { color: var(--secondary-text-color); }
        /* out of the flow: in a corner of the cell, above the arrow */
        .expand-td .pin-mark { position: absolute; top: 3px; right: 2px; }

        /* Detail expansion */
        .detail-td { padding: 0 !important; }

        .detail-wrap {
          display: grid;
          grid-template-rows: 0fr;
          transition: grid-template-rows 0.25s ease;
        }
        .detail-wrap.wrap-open {
          grid-template-rows: 1fr;
        }
        .detail-inner {
          overflow: hidden;
        }

        .detail-table {
          width: 100%;
          padding: 0 8px 8px 8px;
          border-collapse: collapse;
          border-top: 1px solid var(--divider-color, rgba(0,0,0,0.12));
        }

        /* Summary */
        .detail-summary-row td { padding: 8px 0.5em 6px 0.5em; }

        .summary-pill {
          display: inline-block;
          background: rgba(127, 127, 127, 0.16);
          border-radius: 12px;
          padding: 2px 10px;
          font-size: 0.82em;
          margin-right: 5px;
          color: var(--primary-text-color);
        }
        .problem-pill { color: var(--dbi-warn); }

        .detail-divider td {
          border-top: 1px solid var(--divider-color, rgba(0,0,0,0.08));
          padding: 0 !important;
        }

        /* Segments */
        .segment-note-row td.segment-note {
          color: var(--dbi-warn);
          font-size: 0.8em;
          padding-top: 0;
        }
        .segment-header-row td,
        .segment-stop-row td,
        .segment-note-row td,
        .segment-walk-row td {
          padding: 2px 0.5em;
          color: var(--primary-text-color);
          font-size: 0.9em;
        }
        .segment-name-cell { padding-top: 8px !important; }
        .segment-direction { color: var(--secondary-text-color); font-size: 0.9em; }

        .segment-walk-cell {
          color: var(--secondary-text-color);
          font-size: 0.85em !important;
          font-style: italic;
          padding: 4px 0.5em !important;
        }

        .stop-label {
          width: 2em;
          color: var(--secondary-text-color);
          font-size: 0.78em;
          font-weight: bold;
          text-transform: uppercase;
        }
        .stop-name  { color: var(--secondary-text-color); }
        .stop-time  { text-align: right; }
        .stop-platform { width: 4em; text-align: right; }

        .platform {
          background: rgba(127, 127, 127, 0.16);
          border-radius: 4px;
          padding: 1px 5px;
          font-size: 0.8em;
          white-space: nowrap;
        }

        .delay-badge {
          font-size: 0.75em;
          border-radius: 10px;
          padding: 1px 7px;
        }
        .delay-late   { background: rgba(244,67,54,0.14); color: var(--dbi-late); }
        .delay-slight { background: rgba(76,175,80,0.14); color: var(--dbi-ontime); }
      </style>

      <ha-card${title ? ` header="${esc(title)}"` : ""}>
        <div class="card-wrap${this._dark ? " dark" : ""}">
          <table class="main-table">
            <thead>
              <tr>
                ${showStart ? '<th class="left">Start</th>' : ""}
                <th class="left">Verbindung</th>
                <th class="center" style="width:4.5em">Abfahrt</th>
                <th class="center" style="width:4.5em">Ankunft</th>
                <th style="width:1.5em"></th>
              </tr>
            </thead>
            <tbody>
              ${emptyHtml}
              ${rowsHtml}
            </tbody>
          </table>
        </div>
      </ha-card>
    `;
  }

  // 1 unit = ~50px: header + table head + one row per connection
  getCardSize() {
    const rows = parseInt(this._config?.max_connections) || 5;
    // the db skin has no table head, but each connection is about twice as tall
    if (this._config?.skin === "db") return (this._config?.title ? 1 : 0) + rows * 2;
    if (this._config?.skin === "db-compact") return (this._config?.title ? 1 : 0) + rows;
    return (this._config?.title ? 1 : 0) + 1 + rows;
  }

  // Sections dashboard: full width by default, height grows with the details
  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }

  static getConfigElement() {
    return document.createElement("db-info-card-editor");
  }

  static getStubConfig() {
    return { entity_prefix: "", title: "", show_start: true, show_problems: false, show_walk_before: false, show_walk_after: false, delay_threshold: 5, max_connections: 5, hide_city: "" };
  }
}

customElements.define("db-info-card", DbInfoCard);


// The editor is built from Home Assistant's own form elements (ha-form with
// selectors), so it looks and behaves like the editors of the built-in cards
const EDITOR_LABELS = {
  entity_prefix: "Verbindung",
  title: "Titel (optional)",
  skin: "Design",
  delay_threshold: "Verspätung in Rot ab",
  max_connections: "Anzahl Verbindungen",
  hide_city: "Ortsnamen ausblenden (optional)",
  show_start: "Start anzeigen",
  show_problems: "Warnungen unter der Verbindung anzeigen",
  show_walk_before: "Fußweg zur ersten Haltestelle einblenden",
  show_walk_after: "Fußweg zum Ziel einblenden",
};

const EDITOR_HELPERS = {
  entity_prefix: "Es werden nur Sensoren der DB Info Integration angeboten",
  hide_city: "Entfernt diese Ortsnamen aus dem Start, mehrere mit Komma trennen (z.B. Stuttgart, S-Feuerbach)",
  show_problems: "z.B. „Anschluss gefährdet“. In den Details stehen sie immer",
  show_walk_before: "Abfahrt und Dauer zählen ab dem Losgehen am Start. Nur bei Zonen oder Personen als Start, ab DB Info 5.6",
  show_walk_after: "Ankunft und Dauer zählen bis zum Zielort. Nur bei Zonen oder Personen als Ziel, ab DB Info 5.6",
};

class DbInfoCardEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._config = {};
  }

  setConfig(config) {
    this._config = { ...config };
    this._update();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }

  connectedCallback() {
    this._ensureForm();
  }

  // ha-form is loaded lazily by Home Assistant. Asking a built-in card for its
  // editor pulls it in if no other editor has been opened yet
  async _ensureForm() {
    if (this._form || this._loading) return;
    this._loading = true;
    try {
      if (!customElements.get("ha-form") && window.loadCardHelpers) {
        const helpers = await window.loadCardHelpers();
        const card = await helpers.createCardElement({ type: "entities", entities: [] });
        if (card && card.constructor.getConfigElement) await card.constructor.getConfigElement();
      }
    } catch (e) {
      // fall through: the form upgrades as soon as ha-form gets defined
    }
    const form = document.createElement("ha-form");
    form.computeLabel = (schema) => EDITOR_LABELS[schema.name] || schema.name;
    form.computeHelper = (schema) => EDITOR_HELPERS[schema.name];
    form.addEventListener("value-changed", (e) => this._valueChanged(e));
    this.shadowRoot.appendChild(form);
    this._form = form;
    this._update();
  }

  _getConnectionGroups() {
    if (!this._hass) return [];
    const groups = {};
    for (const [entityId, state] of Object.entries(this._hass.states)) {
      const match = entityId.match(/^(sensor\.(.+))_verbindung_\d+$/i);
      if (!match) continue;
      const prefix = match[1] + "_verbindung_";
      if (groups[prefix]) continue;
      const friendlyName = state.attributes.friendly_name || entityId;
      const label = friendlyName.replace(/\s*(verbindung|connection)\s*\d+\s*$/i, "").trim();
      groups[prefix] = label;
    }
    return Object.entries(groups).sort((a, b) => a[1].localeCompare(b[1]));
  }

  _schema() {
    const connections = this._getConnectionGroups().map(([value, label]) => ({ value, label }));
    // keep a prefix that was typed in YAML and matches no sensor (yet) selectable
    const current = this._config.entity_prefix;
    if (current && !connections.some(o => o.value === current)) {
      connections.push({ value: current, label: current });
    }
    return [
      { name: "entity_prefix", required: true, selector: { select: { mode: "dropdown", options: connections } } },
      { name: "title", selector: { text: {} } },
      {
        name: "skin",
        selector: {
          select: {
            mode: "dropdown",
            options: [
              { value: "default", label: "Standard (Tabelle)" },
              { value: "db", label: "Deutsche Bahn (wie bahn.de)" },
              { value: "db-compact", label: "Deutsche Bahn kompakt (eine Zeile pro Verbindung)" },
            ],
          },
        },
      },
      {
        type: "grid",
        name: "",
        schema: [
          { name: "max_connections", selector: { number: { min: 1, max: 5, step: 1, mode: "box" } } },
          { name: "delay_threshold", selector: { number: { min: 1, max: 60, step: 1, mode: "box", unit_of_measurement: "min" } } },
        ],
      },
      { name: "hide_city", selector: { text: {} } },
      { name: "show_start", selector: { boolean: {} } },
      { name: "show_problems", selector: { boolean: {} } },
      { name: "show_walk_before", selector: { boolean: {} } },
      { name: "show_walk_after", selector: { boolean: {} } },
    ];
  }

  // Form values: the config with the card's defaults filled in
  _data() {
    const c = this._config;
    return {
      entity_prefix: c.entity_prefix || "",
      title: c.title || "",
      skin: SKINS.includes(c.skin) ? c.skin : "default",
      max_connections: c.max_connections ?? 5,
      delay_threshold: c.delay_threshold ?? 5,
      hide_city: Array.isArray(c.hide_city) ? c.hide_city.join(", ") : (c.hide_city || ""),
      show_start: c.show_start !== false,
      show_problems: c.show_problems === true,
      show_walk_before: c.show_walk_before === true,
      show_walk_after: c.show_walk_after === true,
    };
  }

  _update() {
    const form = this._form;
    if (!form || !this._hass) return;
    form.hass = this._hass;
    form.data = this._data();
    // a new schema object re-renders the form, so only replace it when it changed
    const schema = this._schema();
    const signature = JSON.stringify(schema);
    if (signature !== this._schemaSignature) {
      this._schemaSignature = signature;
      form.schema = schema;
    }
  }

  _valueChanged(e) {
    e.stopPropagation();
    const value = e.detail.value || {};
    const config = { ...this._config };
    for (const [key, val] of Object.entries(value)) {
      // an emptied field falls back to the card's default
      if (val === undefined || val === null || val === "") delete config[key];
      else config[key] = val;
    }
    const clamp = (key, min, max) => {
      if (config[key] === undefined) return;
      const n = parseInt(config[key]);
      if (isNaN(n)) delete config[key];
      else config[key] = Math.min(max, Math.max(min, n));
    };
    clamp("max_connections", 1, 5);
    clamp("delay_threshold", 1, 60);
    // an untouched YAML list stays a list instead of becoming a string
    if (Array.isArray(this._config.hide_city) && value.hide_city === this._config.hide_city.join(", ")) {
      config.hide_city = this._config.hide_city;
    }
    this._config = config;
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config }, bubbles: true, composed: true }));
  }
}

customElements.define("db-info-card-editor", DbInfoCardEditor);

window.customCards = window.customCards || [];
window.customCards.push({
  type: "db-info-card",
  name: "DB Info Card",
  description: "Deutsche Bahn Verbindungen mit ausklappbaren Details (DB Info Integration)",
});
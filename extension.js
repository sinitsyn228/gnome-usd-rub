import GLib from 'gi://GLib';
import Gio from 'gi://Gio';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Soup from 'gi://Soup?version=3.0';
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const GAP = 16;
const DAYS = 30;
const REFRESH_SEC = 1800;
// GNOME accent -> [pill bg, chart line] (line is lighter for dark card)
const ACCENTS = {
    blue: ['#3584e4', '#78aeed'],
    teal: ['#2190a4', '#5fc4d6'],
    green: ['#3a944a', '#78c98a'],
    yellow: ['#c88800', '#f5c211'],
    orange: ['#ed5b00', '#ff9c5a'],
    red: ['#e62d42', '#ff7b8a'],
    pink: ['#d56199', '#f29cc4'],
    purple: ['#9141ac', '#c78ede'],
    slate: ['#6f8396', '#a5b6c6'],
};
const hex2rgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16) / 255);

const fmt = (n, d = 2) => n.toFixed(d).replace('.', ',').replace('-', '−');
const sgn = (n, d = 2) => (n > 0 ? '+' : '') + fmt(n, d);

export default class UsdRubExtension extends Extension {
    enable() {
        this._series = [];
        this._cancel = new Gio.Cancellable();
        this._session = new Soup.Session({timeout: 15});
        this._signals = [];
        this._ids = [];
        this._clock = null;
        this._iface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._signals.push([this._iface, this._iface.connect('changed::accent-color', () => this._applyAccent())]);

        this._build();
        this._applyAccent();
        Main.layoutManager._backgroundGroup.add_child(this._card);

        this._ids.push(GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 1, () => {
            this._place();
            return this._card ? GLib.SOURCE_CONTINUE : GLib.SOURCE_REMOVE;
        }));
        this._ids.push(GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, REFRESH_SEC, () => {
            this._refresh();
            return GLib.SOURCE_CONTINUE;
        }));
        this._monId = Main.layoutManager.connect('monitors-changed', () => this._place());
        this._refresh();
    }

    disable() {
        this._cancel?.cancel();
        this._cancel = null;
        for (const id of this._ids)
            GLib.source_remove(id);
        this._ids = [];
        if (this._monId) {
            Main.layoutManager.disconnect(this._monId);
            this._monId = 0;
        }
        for (const [obj, id] of this._signals) {
            try { obj.disconnect(id); } catch (e) { /* actor gone */ }
        }
        this._signals = [];
        this._session?.abort();
        this._session = null;
        this._card?.destroy();
        this._card = null;
        this._clock = null;
    }

    _build() {
        this._card = new St.BoxLayout({style_class: 'usd-rub-card', reactive: false});

        const left = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.START,
        });
        left.add_child(new St.Label({text: 'USD/RUB', style_class: 'usd-rub-pair'}));
        left.add_child(new St.Label({text: 'Доллар США', style_class: 'usd-rub-name'}));
        this._value = new St.Label({text: '—', style_class: 'usd-rub-value'});
        left.add_child(this._value);
        this._pill = new St.Label({text: ' ', style_class: 'usd-rub-pill', x_align: Clutter.ActorAlign.START});
        const pillBox = new St.Bin({x_align: Clutter.ActorAlign.START, child: this._pill, style: 'margin-top: 8px;'});
        left.add_child(pillBox);
        this._foot = new St.Label({text: 'ЦБ РФ', style_class: 'usd-rub-foot'});
        left.add_child(this._foot);
        this._card.add_child(left);

        this._chart = new St.DrawingArea({x_expand: true, y_expand: true, style: 'margin-left: 22px; min-width: 190px; min-height: 130px;'});
        this._conn(this._chart, 'repaint', () => this._paint());
        this._card.add_child(this._chart);

        this._conn(this._card, 'notify::width', () => this._place());
        this._conn(this._card, 'notify::height', () => this._place());
    }

    _conn(obj, name, cb) {
        this._signals.push([obj, obj.connect(name, cb)]);
    }

    _applyAccent() {
        if (!this._card)
            return;
        const [bg, line] = ACCENTS[this._iface.get_string('accent-color')] ?? ACCENTS.blue;
        this._line = hex2rgb(line);
        this._pill.set_style(`background-color: ${bg};`);
        this._chart.queue_repaint();
    }

    _findClock() {
        const kids = Main.layoutManager._backgroundGroup.get_children();
        return kids.find(a => a.has_style_class_name?.('usa-clock-card')) ?? null;
    }

    _place() {
        if (!this._card)
            return;
        const clock = this._findClock();
        if (clock && clock !== this._clock) {
            this._clock = clock;
            for (const n of ['notify::x', 'notify::y', 'notify::height', 'notify::width'])
                this._conn(clock, n, () => this._place());
        }
        const wa = Main.layoutManager.getWorkAreaForMonitor(Main.layoutManager.primaryIndex);
        const [w] = this._card.get_size();
        let x, y;
        if (clock) {
            // match the clock card's left edge & width, sit right below it
            this._card.set_style(`min-width: ${Math.max(0, clock.width - 52)}px;`);
            x = clock.x;
            y = clock.y + clock.height + GAP;
        } else {
            x = wa.x + wa.width - w - 24;
            y = wa.y + 24 + 560;
        }
        this._card.set_position(Math.round(x), Math.round(y));
    }

    // ---------- data ----------

    async _get(url) {
        const msg = Soup.Message.new('GET', url);
        const bytes = await this._session.send_and_read_async(msg, GLib.PRIORITY_DEFAULT, this._cancel);
        if (msg.status_code !== 200)
            throw new Error(`HTTP ${msg.status_code}`);
        // ASCII-safe latin1 decode (CBR XML is windows-1251, we only need digits)
        let s = '';
        for (const b of bytes.get_data())
            s += String.fromCharCode(b);
        return s;
    }

    async _refresh() {
        try {
            const daily = JSON.parse(await this._get('https://www.cbr-xml-daily.ru/daily_json.js'));
            const usd = daily.Valute.USD;
            this._cur = usd.Value;
            this._prev = usd.Previous;
            this._date = daily.Date.slice(0, 10);

            const end = new Date();
            const start = new Date(end.getTime() - (DAYS + 5) * 86400000);
            const f = d => `${String(d.getDate()).padStart(2, '0')}/${String(d.getMonth() + 1).padStart(2, '0')}/${d.getFullYear()}`;
            const xml = await this._get(`https://www.cbr.ru/scripts/XML_dynamic.asp?date_req1=${f(start)}&date_req2=${f(end)}&VAL_NM_RQ=R01235`);
            const pts = [];
            for (const m of xml.matchAll(/<Record Date="([\d.]+)"[^>]*>.*?<Value>([\d,]+)<\/Value>/g))
                pts.push({date: m[1], v: parseFloat(m[2].replace(',', '.'))});
            const [y, mo, d] = this._date.split('-');
            const todayStr = `${d}.${mo}.${y}`;
            if (!pts.length || pts[pts.length - 1].date !== todayStr)
                pts.push({date: todayStr, v: this._cur});
            this._series = pts.slice(-DAYS).map(p => p.v);
            this._render();
        } catch (e) {
            if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                console.error(`usd-rub: ${e}`);
        }
    }

    _render() {
        if (!this._card)
            return;
        const diff = this._cur - this._prev;
        const pct = diff / this._prev * 100;
        this._value.text = fmt(this._cur);
        this._pill.text = `${sgn(diff)} (${sgn(pct)}%)`;
        const [y, m, d] = this._date.split('-');
        this._foot.text = `ЦБ РФ на ${d}.${m}.${y}`;
        this._chart.queue_repaint();
    }

    // ---------- chart ----------

    _paint() {
        const cr = this._chart.get_context();
        const [w, h] = this._chart.get_surface_size();
        const s = this._series;
        const L = this._line ?? [0.655, 0.608, 0.961];
        if (s.length > 1) {
            const pad = 4;
            let min = Math.min(...s), max = Math.max(...s);
            const span = (max - min) || 1;
            min -= span * 0.04; max += span * 0.04;
            const X = i => pad + i / (s.length - 1) * (w - 2 * pad);
            const Y = v => h - pad - (v - min) / (max - min) * (h - 2 * pad);

            // area
            cr.moveTo(X(0), h);
            s.forEach((v, i) => cr.lineTo(X(i), Y(v)));
            cr.lineTo(X(s.length - 1), h);
            cr.closePath();
            cr.setSourceRGBA(L[0], L[1], L[2], 0.2);
            cr.fill();

            // line
            cr.setSourceRGB(...L);
            cr.setLineWidth(2);
            cr.setLineJoin(1);
            cr.setLineCap(1);
            s.forEach((v, i) => (i ? cr.lineTo(X(i), Y(v)) : cr.moveTo(X(i), Y(v))));
            cr.stroke();
        }
        cr.$dispose();
    }
}

#!/usr/bin/env python3
"""GUI for the local chess game databases (scripts/game_db.py).
Each download category (source) is saved to its own .db file; searching can span any of them."""
import concurrent.futures as cf, json, re, threading, time, tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, scrolledtext, simpledialog, ttk

import game_db as G

DATA = G.DB_PATH.parent
OPENINGS_JS = Path(__file__).resolve().parent.parent / "js" / "openings-data.js"


def load_eco_list():
    """Load (eco, opening, variation, pgn) rows from js/openings-data.js."""
    if not OPENINGS_JS.exists():
        return []
    text = OPENINGS_JS.read_text(encoding="utf-8")
    m = re.search(r"OPENINGS_CATALOG\s*=\s*(\[.*\]);", text, re.S)
    if not m:
        return []
    rows = []
    for fam in json.loads(m.group(1)):
        name = fam.get("name", "")
        for v in fam.get("variations", []):
            rows.append((v.get("eco", ""), name, v.get("v", ""), v.get("pgn", ""), v.get("n", 0)))
    rows.sort(key=lambda r: (r[0], -r[4], r[1], r[2]))
    return [(r[0], r[1], r[2], r[3]) for r in rows]


def strip_pgn_moves(pgn):
    return " ".join(re.sub(r"\d+\.(\.\.)?", " ", pgn).split())


def format_moves_pgn(moves, result):
    toks = (moves or "").split()
    parts = []
    for i in range(0, len(toks), 2):
        num = i // 2 + 1
        if i + 1 < len(toks):
            parts.append(f"{num}. {toks[i]} {toks[i + 1]}")
        else:
            parts.append(f"{num}. {toks[i]}")
    if result:
        parts.append(result)
    return " ".join(parts)


def row_to_pgn(r):
    date, white, welo, black, belo, result, eco, opening, site, moves = r[:10]
    tags = [
        ("Site", site or "?"),
        ("Date", (date or "????-??-??").replace("-", ".")),
        ("White", white or "?"),
        ("Black", black or "?"),
        ("Result", result or "*"),
    ]
    if welo:
        tags.append(("WhiteElo", str(welo)))
    if belo:
        tags.append(("BlackElo", str(belo)))
    if eco:
        tags.append(("ECO", eco))
    if opening:
        tags.append(("Opening", opening))
    hdr = "\n".join(f'[{k} "{str(v).replace(chr(34), chr(39))}"]' for k, v in tags)
    return f"{hdr}\n\n{format_moves_pgn(moves, result or '*')}\n"
# key -> (label, default db file)
SOURCES = {
    "monthly": ("Lichess monthly dump (online games, millions)", DATA / "lichess_monthly.db"),
    "lichess": ("Lichess player games", DATA / "lichess_players.db"),
    "chesscom": ("Chess.com player games", DATA / "chesscom_players.db"),
    "twic": ("TWIC master OTB games (weekly, since 2012)", DATA / "twic_masters.db"),
    "twic_old": ("Old TWIC master games (~1998-2012, GitHub mirror)", DATA / "twic_old.db"),
    "file": ("Local PGN files (.pgn .zip .zst .gz .bz2)", DATA / "imported_files.db"),
}


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.geometry("1100x700")
        self.stop = False
        self._eco_cache = None
        self._ro_conns = {}                     # resolved path str -> (sqlite3.Connection, Lock)
        self._ro_guard = threading.Lock()
        self.sel = {k: tk.BooleanVar(value=(k == "monthly")) for k in SOURCES}
        self.paths = {k: tk.StringVar(value=str(v[1])) for k, v in SOURCES.items()}
        self.searchsel = {k: tk.BooleanVar(value=True) for k in SOURCES}
        nb = ttk.Notebook(self); nb.pack(fill="both", expand=True)
        self.t_search, self.t_dl = ttk.Frame(nb, padding=8), ttk.Frame(nb, padding=8)
        nb.add(self.t_search, text="Search"); nb.add(self.t_dl, text="Download / Import")
        self.build_search(); self.build_dl()
        self.update_title()
        self.protocol("WM_DELETE_WINDOW", self.on_close)

    # ---------- helpers ----------
    def _get_ro(self, path):
        key = str(Path(path).resolve())
        with self._ro_guard:
            entry = self._ro_conns.get(key)
            if entry is None:
                entry = (G.connect_ro(key), threading.Lock())
                self._ro_conns[key] = entry
            return entry

    def _drop_ro(self, path):
        key = str(Path(path).resolve())
        with self._ro_guard:
            entry = self._ro_conns.pop(key, None)
        if entry is not None:
            conn, lock = entry
            with lock:
                conn.close()

    def on_close(self):
        with self._ro_guard:
            entries = list(self._ro_conns.values())
            self._ro_conns.clear()
        for conn, lock in entries:
            with lock:
                conn.close()
        self.destroy()

    def existing(self, key):
        p = Path(self.paths[key].get())
        return p if p.exists() else None

    def update_title(self):
        total = 0
        for k in SOURCES:
            p = self.existing(k)
            if p:
                total += G.quick_count(p)
        self.title(f"Chess Game Database - {total:,} games")

    # ---------- search tab ----------
    def build_search(self):
        f = self.t_search
        self.sv = {k: tk.StringVar() for k in ("player", "white", "black", "eco", "opening", "min_elo", "moves")}
        self.result, self.limit = tk.StringVar(), tk.StringVar(value="200")
        src = ttk.LabelFrame(f, text="Search in databases"); src.pack(fill="x", pady=(0, 6))
        for k, (lab, _) in SOURCES.items():
            ttk.Checkbutton(src, text=lab.split(" (")[0], variable=self.searchsel[k]).pack(side="left", padx=6)
        labels = [("Player", "player"), ("White", "white"), ("Black", "black"), ("ECO", "eco"),
                  ("Opening", "opening"), ("Min Elo (both)", "min_elo"), ("Opening moves", "moves")]
        grid = ttk.Frame(f); grid.pack(fill="x")
        for i, (lab, k) in enumerate(labels):
            r, c = divmod(i, 4)
            ttk.Label(grid, text=lab).grid(row=r * 2, column=c, sticky="w", padx=4)
            if k == "eco":
                ef = ttk.Frame(grid)
                ef.grid(row=r * 2 + 1, column=c, sticky="w", padx=4, pady=(0, 6))
                ttk.Entry(ef, textvariable=self.sv[k], width=16).pack(side="left")
                ttk.Button(ef, text="List", width=5, command=self.open_eco_list).pack(side="left", padx=(4, 0))
            else:
                ttk.Entry(grid, textvariable=self.sv[k], width=24).grid(row=r * 2 + 1, column=c, padx=4, pady=(0, 6))
        ttk.Label(grid, text="Result").grid(row=2, column=3, sticky="w", padx=4)
        ttk.Combobox(grid, textvariable=self.result, values=["", "1-0", "0-1", "1/2-1/2"], width=10,
                     state="readonly").grid(row=3, column=3, sticky="w", padx=4)
        bar = ttk.Frame(f); bar.pack(fill="x", pady=4)
        ttk.Button(bar, text="Search", command=self.do_search).pack(side="left")
        ttk.Label(bar, text="  Max rows").pack(side="left")
        ttk.Entry(bar, textvariable=self.limit, width=7).pack(side="left")
        ttk.Button(bar, text="Create Folder for Search", command=self.save_search_folder).pack(side="left", padx=(8, 0))
        self.count_lbl = ttk.Label(bar, text=""); self.count_lbl.pack(side="right")
        cols = ("date", "white", "welo", "black", "belo", "result", "eco", "opening", "source")
        self.tree = ttk.Treeview(f, columns=cols, show="headings", height=14)
        for c, w in zip(cols, (90, 150, 55, 150, 55, 70, 50, 250, 110)):
            self.tree.heading(c, text=c.title()); self.tree.column(c, width=w)
        self.tree.pack(fill="both", expand=True)
        self.tree.bind("<<TreeviewSelect>>", self.show_game)
        self.detail = scrolledtext.ScrolledText(f, height=6, wrap="word"); self.detail.pack(fill="x", pady=4)
        self.rows = {}

    def do_search(self):
        s = {k: v.get().strip() for k, v in self.sv.items()}
        lim = int(self.limit.get() or 200)
        kw = dict(player=s["player"], white=s["white"], black=s["black"], eco=s["eco"], opening=s["opening"],
                  result=self.result.get(), min_elo=int(s["min_elo"]) if s["min_elo"].isdigit() else None,
                  moves=s["moves"])
        targets = [(k, self.existing(k)) for k in SOURCES if self.searchsel[k].get()]
        self.count_lbl.config(text="searching...")
        self.tree.delete(*self.tree.get_children()); self.rows = {}

        def search_one(item):
            k, path = item
            label = SOURCES[k][0].split(" (")[0]
            conn, lock = self._get_ro(path)
            with lock:
                return [(r, label) for r in G.search(conn, lim, **kw)]

        def job():
            t0 = time.time()
            active = [(k, p) for k, p in targets if p]
            found = []
            if len(active) == 1:
                found = search_one(active[0])
            elif active:
                with cf.ThreadPoolExecutor(max_workers=len(active)) as ex:
                    for res in ex.map(search_one, active):
                        found += res
            found.sort(key=lambda x: x[0][0] or "", reverse=True)
            self.after(0, lambda: self.show_results(found[:lim], time.time() - t0))
        threading.Thread(target=job, daemon=True).start()

    def show_results(self, found, secs=0.0):
        for r, src in found:
            iid = self.tree.insert("", "end", values=r[:8] + (src,)); self.rows[iid] = r
        self.count_lbl.config(text=f"{len(self.rows)} shown in {secs:.1f}s")

    def save_search_folder(self):
        if not self.rows:
            messagebox.showinfo("No Results", "Run a search first, then click Create Folder for Search.")
            return
        s = {k: v.get().strip() for k, v in self.sv.items()}
        parts = [s[k] for k in ("player", "white", "black", "eco", "opening") if s[k]]
        if s["min_elo"].isdigit():
            parts.append(f"{s['min_elo']}+")
        if self.result.get():
            parts.append(self.result.get().replace("/", "-"))
        default_name = "_".join(parts) if parts else time.strftime("search_%Y-%m-%d_%H%M")
        default_name = re.sub(r'[<>:"/\\|?*]+', "_", default_name).strip(" ._")[:60] or "saved_search"

        name = simpledialog.askstring("Create Folder for Search", "Folder name:", initialvalue=default_name, parent=self)
        if not name:
            return
        safe_name = re.sub(r'[<>:"/\\|?*]+', "_", name.strip()).strip(" ._")
        if not safe_name:
            messagebox.showerror("Invalid Name", "Please enter a valid folder name.")
            return

        folder = DATA / "saved_searches" / safe_name
        folder.mkdir(parents=True, exist_ok=True)
        games = list(self.rows.values())
        pgn_text = "\n\n".join(row_to_pgn(r) for r in games)
        (folder / "games.pgn").write_text(pgn_text, encoding="utf-8")
        meta = {
            "name": name.strip(),
            "created": time.strftime("%Y-%m-%d %H:%M:%S"),
            "count": len(games),
            "filters": {**s, "result": self.result.get(), "limit": self.limit.get()},
            "sources": [k for k in SOURCES if self.searchsel[k].get()],
        }
        (folder / "search_info.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        messagebox.showinfo("Folder Created", f"Saved {len(games):,} games to:\n{folder}\n\n• games.pgn\n• search_info.json")
    def show_game(self, _):
        sel = self.tree.selection()
        if sel:
            r = self.rows[sel[0]]
            self.detail.delete("1.0", "end")
            self.detail.insert("end", f"{r[1]} vs {r[3]}  {r[5]}\n{r[8]}\n\n{r[9]}")

    def open_eco_list(self):
        if self._eco_cache is None:
            self._eco_cache = load_eco_list()
        win = tk.Toplevel(self)
        win.title("ECO Code List")
        win.geometry("860x520")
        win.transient(self)

        top = ttk.Frame(win, padding=8); top.pack(fill="x")
        ttk.Label(top, text="Filter:").pack(side="left")
        qvar = tk.StringVar(value=self.sv["eco"].get().strip())
        vol_var = tk.StringVar(value="All")
        ent = ttk.Entry(top, textvariable=qvar, width=32)
        ent.pack(side="left", padx=6)
        ent.focus_set()
        for v in ("All", "A", "B", "C", "D", "E"):
            ttk.Radiobutton(top, text=v, value=v, variable=vol_var,
                            command=lambda: refresh()).pack(side="left", padx=3)
        cnt_lbl = ttk.Label(top, text=""); cnt_lbl.pack(side="right")

        mid = ttk.Frame(win, padding=(8, 0)); mid.pack(fill="both", expand=True)
        cols = ("eco", "opening", "variation", "moves")
        tv = ttk.Treeview(mid, columns=cols, show="headings", selectmode="browse")
        for c, w in zip(cols, (55, 190, 260, 320)):
            tv.heading(c, text=c.title()); tv.column(c, width=w)
        sb = ttk.Scrollbar(mid, orient="vertical", command=tv.yview)
        tv.configure(yscrollcommand=sb.set)
        tv.pack(side="left", fill="both", expand=True)
        sb.pack(side="right", fill="y")

        def refresh(*_):
            q = qvar.get().strip().lower()
            vol = vol_var.get()
            tv.delete(*tv.get_children())
            shown = 0
            for eco, name, var, pgn in self._eco_cache:
                if vol != "All" and not eco.startswith(vol):
                    continue
                if q and q not in f"{eco} {name} {var} {pgn}".lower():
                    continue
                tv.insert("", "end", values=(eco, name, var, pgn))
                shown += 1
            cnt_lbl.config(text=f"{shown:,} lines")

        def selected():
            sel = tv.selection()
            return tv.item(sel[0], "values") if sel else None

        def use_eco(*_):
            vals = selected()
            if vals:
                self.sv["eco"].set(vals[0])
                win.destroy()

        def use_moves(*_):
            vals = selected()
            if vals:
                self.sv["moves"].set(strip_pgn_moves(vals[3]))
                win.destroy()

        tv.bind("<Double-1>", use_eco)
        tv.bind("<Return>", use_eco)
        qvar.trace_add("write", refresh)

        bot = ttk.Frame(win, padding=8); bot.pack(fill="x")
        ttk.Button(bot, text="Use ECO", command=use_eco).pack(side="left")
        ttk.Button(bot, text="Use Moves", command=use_moves).pack(side="left", padx=6)
        ttk.Button(bot, text="Close", command=win.destroy).pack(side="right")
        refresh()

    # ---------- download tab ----------
    def build_dl(self):
        f = self.t_dl
        self.month_from, self.month_to = tk.StringVar(value="2024-01"), tk.StringVar(value="2024-01")
        self.dl_elo = tk.StringVar(value="2200")
        self.dl_limit, self.name = tk.StringVar(value=""), tk.StringVar()
        self.dl_all_months = tk.BooleanVar(value=False)
        self.dl_max = tk.StringVar(value="1000")
        self._lichess_months = []
        ttk.Label(f, text="Tick one or more sources. Each is saved to its own database file (change the path or Browse).").grid(
            row=0, column=0, columnspan=4, sticky="w", pady=(0, 6))
        extra = {
            "monthly": [
                ("From YYYY-MM", self.month_from, 8),
                ("To YYYY-MM", self.month_to, 8),
                ("Min Elo", self.dl_elo, 6),
                ("Max games/mo (blank=all)", self.dl_limit, 8),
            ],
            "lichess": [("Username", self.name, 14), ("Max games", self.dl_max, 7)],
            "chesscom": [("Username (shared with Lichess player)", None, 0)],
        }
        r = 1
        for k, (lab, _) in SOURCES.items():
            ttk.Checkbutton(f, text=lab, variable=self.sel[k]).grid(row=r, column=0, sticky="w")
            ttk.Entry(f, textvariable=self.paths[k], width=55).grid(row=r, column=1, padx=6)
            ttk.Button(f, text="Browse", command=lambda k=k: self.pick(k)).grid(row=r, column=2)
            r += 1
            if k in ("monthly", "lichess"):
                o = ttk.Frame(f); o.grid(row=r, column=0, columnspan=3, sticky="w", padx=24)
                for i, (t, var, wd) in enumerate(extra[k]):
                    ttk.Label(o, text=t).grid(row=0, column=i * 2, padx=4)
                    if k == "monthly" and var in (self.month_from, self.month_to):
                        cb = ttk.Combobox(o, textvariable=var, width=wd, state="readonly")
                        cb.grid(row=0, column=i * 2 + 1)
                        if var is self.month_from:
                            self.cb_from = cb
                        else:
                            self.cb_to = cb
                    else:
                        ttk.Entry(o, textvariable=var, width=wd).grid(row=0, column=i * 2 + 1)
                if k == "monthly":
                    ttk.Checkbutton(o, text="All months", variable=self.dl_all_months,
                                    command=self._toggle_month_range).grid(
                        row=0, column=len(extra[k]) * 2, padx=(10, 0)
                    )
                r += 1
        b = ttk.Frame(f); b.grid(row=r, column=0, columnspan=3, sticky="w", pady=8)
        ttk.Button(b, text="Start selected", command=self.start).pack(side="left")
        ttk.Button(b, text="Stop (progress is kept)", command=lambda: setattr(self, "stop", True)).pack(side="left", padx=6)
        self.log = scrolledtext.ScrolledText(f, height=14); self.log.grid(row=r + 1, column=0, columnspan=3, sticky="nsew")
        f.rowconfigure(r + 1, weight=1); f.columnconfigure(1, weight=1)
        self._load_lichess_months()

    def _toggle_month_range(self):
        state = "disabled" if self.dl_all_months.get() else "readonly"
        self.cb_from.config(state=state)
        self.cb_to.config(state=state)

    def _load_lichess_months(self):
        def fetch():
            try:
                months = G.list_lichess_months()
            except Exception as e:
                self.say(f"Could not fetch Lichess month list: {e}")
                return
            if not months:
                return
            def apply():
                self._lichess_months = months
                self.cb_from["values"] = months
                self.cb_to["values"] = months
                if self.month_from.get() not in months:
                    self.month_from.set(months[-1])
                if self.month_to.get() not in months:
                    self.month_to.set(months[-1])
            self.after(0, apply)
        threading.Thread(target=fetch, daemon=True).start()

    def pick(self, k):
        p = filedialog.asksaveasfilename(defaultextension=".db", initialfile=Path(self.paths[k].get()).name,
                                         initialdir=str(Path(self.paths[k].get()).parent),
                                         filetypes=[("SQLite DB", "*.db")], confirmoverwrite=False)
        if p:
            self.paths[k].set(p)

    def say(self, msg):
        self.after(0, lambda: (self.log.insert("end", msg + "\n"), self.log.see("end")))

    def start(self):
        chosen = [k for k in SOURCES if self.sel[k].get()]
        if not chosen:
            self.say("Tick at least one source."); return
        files = None
        if "file" in chosen:
            files = filedialog.askopenfilenames(filetypes=[("PGN", "*.pgn *.zip *.zst *.gz *.bz2")])
            if not files:
                chosen.remove("file")
        self.stop = False
        threading.Thread(target=self.work_all, args=(chosen, files), daemon=True).start()

    def work_all(self, chosen, files):
        stop = lambda: self.stop
        prog = lambda n, rate: self.say(f"  {n:,} games ({rate:,.0f}/s)")
        for k in chosen:
            if self.stop: break
            path = self.paths[k].get()
            self._drop_ro(path)
            db = G.bulk_connect(path)
            before = G.count(db)
            self.say(f"=== {SOURCES[k][0]} -> {path}")
            t0 = time.time()
            try:
                if k == "monthly":
                    lim = int(self.dl_limit.get() or 0) or None
                    elo = int(self.dl_elo.get() or 0)
                    first = self.month_from.get().strip() or None
                    last = self.month_to.get().strip() or None
                    if self.dl_all_months.get():
                        G.run_monthly_all(db, None, None, lim, elo, self.say, prog, stop)
                    elif first and first == last:
                        G.run_monthly(db, first, lim, elo, self.say, prog, stop)
                    else:
                        G.run_monthly_all(db, first, last, lim, elo, self.say, prog, stop)
                elif k == "lichess":
                    G.run_lichess_user(db, self.name.get().strip(), int(self.dl_max.get() or 0) or None,
                                       None, self.say, prog, stop)
                elif k == "chesscom":
                    G.run_chesscom(db, self.name.get().strip(), 0, self.say, prog, stop)
                elif k == "twic":
                    G.run_twic(db, 920, None, self.say, prog, stop)
                elif k == "twic_old":
                    G.run_twic_old(db, 210, 919, self.say, prog, stop)
                else:
                    G.run_files(db, files, 0, self.say, prog, stop)
            except Exception as e:
                self.say(f"ERROR: {e}")
            finally:
                G.finish_bulk(db, self.say)
            self.say(f"Finished in {time.time() - t0:,.0f}s. Added {G.count(db) - before:,}. "
                     f"This database: {G.count(db):,}")
            db.close()
        self.after(0, self.update_title)

if __name__ == "__main__":
    App().mainloop()

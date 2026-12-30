#!/usr/bin/env python3
"""Simple GUI for import_chess_book.py: pick a book, click Convert, get a course .json."""

import subprocess
import sys
import threading
import tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, scrolledtext, ttk

SCRIPT = Path(__file__).with_name("import_chess_book.py")


class App(tk.Tk):
    def __init__(self):
        super().__init__()
        self.title("Chess Book Importer")
        self.geometry("620x420")
        self.in_var = tk.StringVar()
        self.out_var = tk.StringVar()
        self.title_var = tk.StringVar(value="Imported Chess Book")
        self.author_var = tk.StringVar(value="Unknown Author")

        frm = ttk.Frame(self, padding=12)
        frm.pack(fill="both", expand=True)
        frm.columnconfigure(1, weight=1)

        ttk.Label(frm, text="Book file:").grid(row=0, column=0, sticky="w", pady=4)
        ttk.Entry(frm, textvariable=self.in_var).grid(row=0, column=1, sticky="ew", padx=6)
        ttk.Button(frm, text="Browse…", command=self.pick_input).grid(row=0, column=2)

        ttk.Label(frm, text="Title:").grid(row=1, column=0, sticky="w", pady=4)
        ttk.Entry(frm, textvariable=self.title_var).grid(row=1, column=1, columnspan=2, sticky="ew", padx=6)

        ttk.Label(frm, text="Author:").grid(row=2, column=0, sticky="w", pady=4)
        ttk.Entry(frm, textvariable=self.author_var).grid(row=2, column=1, columnspan=2, sticky="ew", padx=6)

        ttk.Label(frm, text="Save as:").grid(row=3, column=0, sticky="w", pady=4)
        ttk.Entry(frm, textvariable=self.out_var).grid(row=3, column=1, sticky="ew", padx=6)
        ttk.Button(frm, text="Browse…", command=self.pick_output).grid(row=3, column=2)

        self.btn = ttk.Button(frm, text="Convert", command=self.convert)
        self.btn.grid(row=4, column=0, columnspan=3, pady=10)

        self.log = scrolledtext.ScrolledText(frm, height=12, state="disabled")
        self.log.grid(row=5, column=0, columnspan=3, sticky="nsew")
        frm.rowconfigure(5, weight=1)

        ttk.Label(
            frm,
            text="Then in the app: Course mode → ➕ Import → Book JSON → load the saved file.",
        ).grid(row=6, column=0, columnspan=3, sticky="w", pady=(8, 0))

    def pick_input(self):
        p = filedialog.askopenfilename(
            title="Choose a chess book",
            filetypes=[("Books", "*.epub *.txt *.html *.htm *.pgn"), ("All files", "*.*")],
        )
        if not p:
            return
        self.in_var.set(p)
        path = Path(p)
        if self.title_var.get() in ("", "Imported Chess Book"):
            self.title_var.set(path.stem.replace("_", " ").replace("-", " ").title())
        if not self.out_var.get():
            self.out_var.set(str(path.with_suffix(".json")))

    def pick_output(self):
        p = filedialog.asksaveasfilename(
            defaultextension=".json", filetypes=[("Course JSON", "*.json")]
        )
        if p:
            self.out_var.set(p)

    def write(self, text):
        self.log.configure(state="normal")
        self.log.insert("end", text)
        self.log.see("end")
        self.log.configure(state="disabled")

    def convert(self):
        src, out = self.in_var.get().strip(), self.out_var.get().strip()
        if not src or not Path(src).exists():
            messagebox.showerror("Error", "Please choose a valid book file.")
            return
        if not out:
            messagebox.showerror("Error", "Please choose where to save the .json file.")
            return
        cmd = [
            sys.executable, str(SCRIPT), src,
            "--title", self.title_var.get(),
            "--author", self.author_var.get(),
            "--out", out,
        ]
        self.btn.configure(state="disabled")
        self.write("Converting… this can take a moment.\n")

        def work():
            try:
                r = subprocess.run(cmd, capture_output=True, text=True, encoding="utf-8", errors="replace")
                msg = (r.stdout or "") + (r.stderr or "")
                ok = r.returncode == 0
            except Exception as e:  # noqa: BLE001
                msg, ok = str(e), False
            self.after(0, lambda: self.done(ok, msg, out))

        threading.Thread(target=work, daemon=True).start()

    def done(self, ok, msg, out):
        self.btn.configure(state="normal")
        self.write(msg + "\n")
        if ok:
            self.write(f"Done! Saved to {out}\n")
            messagebox.showinfo("Done", f"Saved:\n{out}")
        else:
            messagebox.showerror("Failed", "Conversion failed. See the log for details.")


if __name__ == "__main__":
    App().mainloop()

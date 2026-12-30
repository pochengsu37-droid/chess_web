@echo off
cd /d "%~dp0"
python scripts\book_importer_gui.py || py scripts\book_importer_gui.py

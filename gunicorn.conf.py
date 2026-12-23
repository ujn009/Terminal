"""How a web host runs the app. "gunicorn app:app" reads this file by itself."""

workers = 1  # one process, so that all visitors share the same answers (see app.py)
threads = 16
timeout = 60

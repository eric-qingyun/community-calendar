"""Online SQLite snapshots. Run as root, outside the web root."""
import os, sqlite3, datetime, pathlib, contextlib, tempfile
os.umask(0o077)
P = pathlib.Path
src = P(os.getenv('DATA_DIR','/var/lib/community-calendar'))/'events.db'
root = P(os.getenv('BACKUP_DIR','/var/backups/community-calendar'))
root.mkdir(mode=0o700, parents=True, exist_ok=True)
today = datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=8))).date()
with tempfile.TemporaryDirectory(dir=root) as tmp:
    file = P(tmp)/'snapshot.db'
    with contextlib.closing(sqlite3.connect(src.resolve().as_uri()+'?mode=ro', uri=True)) as db, contextlib.closing(sqlite3.connect(file)) as copy:
        db.backup(copy, pages=256)
        if copy.execute('PRAGMA integrity_check').fetchall()!=[('ok',)] or not copy.execute("SELECT count(*) FROM events").fetchone():
            raise RuntimeError('Invalid database')
        copy.execute('PRAGMA journal_mode=DELETE')
    for group, key, keep in [('daily',today.isoformat(),30),('weekly',today.strftime('%G-W%V'),12),('monthly',today.strftime('%Y-%m'),12)]:
        folder=root/group
        folder.mkdir(exist_ok=True)
        tmpfile=P(tmp)/group
        os.link(file,tmpfile)
        os.replace(tmpfile,folder/(key+'.db'))
        for old in sorted(folder.glob('*.db'))[:-keep]:
            old.unlink()
print('Verified SQLite snapshot',today)

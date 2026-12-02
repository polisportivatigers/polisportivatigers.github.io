"""Allinea date e orari delle partite non ancora giocate a quelli del calendario CSI.
Gira ogni mattina dopo aggiorna_csi.py. Entra come staff (password nel segreto QUINTO_STAFF_PASSWORD)
e corregge solo le partite del CSI che nell'app risultano in programma con data o ora diversa.
Con DRY=1 mostra le correzioni senza salvarle."""
import json, os, re, sys, urllib.request

FONTE = 'https://quinto-csi-saro.rossgna.chatgpt.site/api/csi'
KEY = 'AIzaSyCtOp0HFW_rx6kuIk-lFxJCx2LLF1P7Fo0'  # chiave pubblica di Firebase, la stessa di config.js
EMAIL = 'mister@quinto-tigers.app'
DB = 'https://firestore.googleapis.com/v1/projects/quinto-tigers/databases/(default)/documents/'
MAX_CORREZIONI = 8  # se il calendario CSI cambiasse troppe partite insieme è più probabile un errore della fonte: non si tocca nulla
DRY = os.environ.get('DRY') == '1'


def chiama(url, dati=None, metodo=None, token=None):
    h = {'Content-Type': 'application/json', 'User-Agent': 'QUINTO-Polisportiva-Tigers/1.0'}
    if token:
        h['Authorization'] = 'Bearer ' + token
    r = urllib.request.Request(url, data=json.dumps(dati).encode() if dati is not None else None, headers=h, method=metodo)
    with urllib.request.urlopen(r, timeout=60) as x:
        return json.load(x)


def campo(f, k):
    v = f.get(k)
    return next(iter(v.values())) if v else None


password = os.environ.get('QUINTO_STAFF_PASSWORD', '')
if not password:
    print('Manca la password dello staff (segreto QUINTO_STAFF_PASSWORD): nessuna correzione al calendario.')
    sys.exit(0)

csi = {}
for s in (chiama(FONTE).get('snapshot') or {}).get('scores') or []:
    if re.fullmatch(r'\d{4}-\d{2}-\d{2}', s.get('date') or '') and re.fullmatch(r'\d{2}:\d{2}', s.get('time') or ''):
        csi[s['code']] = (s['date'], s['time'])
if len(csi) < 20:
    sys.exit('Calendario CSI incompleto: nessuna correzione.')

token = chiama('https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=' + KEY,
               {'email': EMAIL, 'password': password, 'returnSecureToken': True})['idToken']

partite, pagina = [], ''
while True:
    r = chiama(DB + 'matches?pageSize=300' + ('&pageToken=' + pagina if pagina else ''), token=token)
    partite += r.get('documents', [])
    pagina = r.get('nextPageToken', '')
    if not pagina:
        break

correzioni = []
for d in partite:
    f = d['fields']
    codice = campo(f, 'sourceCode')
    if not codice or codice not in csi or campo(f, 'status') not in ('scheduled', None):
        continue
    nuova = csi[codice]
    if (campo(f, 'date'), campo(f, 'time')) != nuova:
        correzioni.append((d['name'].split('/documents/')[1], campo(f, 'opponent'), (campo(f, 'date'), campo(f, 'time')), nuova))

if not correzioni:
    print('Calendario già allineato al CSI.')
    sys.exit(0)
if len(correzioni) > MAX_CORREZIONI:
    for c in correzioni:
        print('da controllare:', c)
    sys.exit(f'{len(correzioni)} partite cambiate insieme: troppe, nessuna correzione automatica.')
for percorso, avversario, prima, dopo in correzioni:
    print(f'{avversario}: {prima[0]} {prima[1]} -> {dopo[0]} {dopo[1]}' + (' (prova, non salvata)' if DRY else ''))
    if not DRY:
        chiama(DB + percorso + '?updateMask.fieldPaths=date&updateMask.fieldPaths=time',
               {'fields': {'date': {'stringValue': dopo[0]}, 'time': {'stringValue': dopo[1]}}}, 'PATCH', token)

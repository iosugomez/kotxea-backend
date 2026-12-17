
import os
import json
import threading
from flask import Flask, request, jsonify, Response
from flask_cors import CORS
from github import Github
from datetime import datetime

# Configuración
GITHUB_TOKEN = os.environ.get('GITHUB_TOKEN')
USR_TOKEN = os.environ.get('USR_TOKEN')
REPO_NAME = 'iosugomez/kotxea-backend'
DATA_PATH = 'datos/datos.json'
CONFIG_PATH = 'datos/config.json'
CSV_VIAJES_PATH = 'datos/viajes.csv'
CSV_DINERO_PATH = 'datos/dinero.csv'
BASE_BALANCES = {'Iosu': -0.14, 'Asier': 0.34, 'Itziar': -0.27, 'Lide': 0.07}
PARTICIPANTES_POR_DEFECTO = [
    {'nombre': 'Iosu', 'activo': True, 'color': '#667eea'},
    {'nombre': 'Lide', 'activo': True, 'color': '#e84393'},
    {'nombre': 'Asier', 'activo': True, 'color': '#00b894'},
    {'nombre': 'Itziar', 'activo': True, 'color': '#e17055'},
]

def config_por_defecto():
    return {'participantes': [dict(p) for p in PARTICIPANTES_POR_DEFECTO]}

def validar_config(config):
    if not isinstance(config, dict) or not isinstance(config.get('participantes'), list):
        return False
    vistos = set()
    for p in config['participantes']:
        if not isinstance(p, dict):
            return False
        nombre = p.get('nombre')
        if not isinstance(nombre, str) or not nombre.strip() or nombre != nombre.strip():
            return False
        clave = nombre.lower()
        if clave in vistos:
            return False
        vistos.add(clave)
        if 'activo' in p and not isinstance(p['activo'], bool):
            return False
        color = p.get('color')
        if color is not None and (not isinstance(color, str) or not color):
            return False
    return bool(vistos)

app = Flask(__name__)
CORS(app)

# Lock para serializar operaciones de escritura en GitHub (evita race conditions)
sync_lock = threading.Lock()

def get_github_repo():
    g = Github(GITHUB_TOKEN)
    repo = g.get_repo(REPO_NAME)
    return repo

def generar_csv_viajes(registros):
    # Calcula saldos y genera CSV de viajes (ignora liquidaciones)
    # Valores iniciales base (de meses anteriores)
    saldos = dict(BASE_BALANCES)

    def asegurar(nombre):
        if isinstance(nombre, str) and nombre and nombre not in saldos:
            saldos[nombre] = 0

    for reg in registros:
        if reg.get('tipo') == 'liquidacion':
            continue
        asegurar(reg.get('conductor'))
        for p in reg.get('pasajeros', []):
            asegurar(p)
        valor_viaje = reg.get('valorViaje', 1)
        total = len(reg['pasajeros']) + 1
        c = valor_viaje / total
        saldos[reg['conductor']] += (valor_viaje - c)
        for p in reg['pasajeros']:
            saldos[p] -= c
    csv = 'Persona,Balance\n'
    for p, s in sorted(saldos.items(), key=lambda x: x[1]):
        csv += f'{p},{s:.3f}\n'
    csv += '\nFecha,Conductor,Pasajeros,Número de Pasajeros,Valor del Viaje\n'
    for reg in registros:
        if reg.get('tipo') == 'liquidacion':
            continue
        valor_viaje = reg.get('valorViaje', 1)
        csv += f"{reg['fecha']},{reg['conductor']},\"{'|'.join(reg['pasajeros'])}\",{len(reg['pasajeros'])},{valor_viaje:.2f}\n"
    return csv

def generar_csv_dinero(registros):
    saldos = {p['nombre']: 0 for p in PARTICIPANTES_POR_DEFECTO}

    def asegurar(nombre):
        if isinstance(nombre, str) and nombre and nombre not in saldos:
            saldos[nombre] = 0

    for reg in registros:
        if reg.get('tipo') == 'liquidacion':
            if reg.get('subtipo') == 'total':
                for p, v in reg.get('ajustes', {}).items():
                    asegurar(p)
                    saldos[p] += v
            elif reg.get('subtipo') == 'parcial':
                de, para, cantidad = reg.get('de'), reg.get('para'), reg.get('cantidad', 0)
                asegurar(de)
                if de:
                    saldos[de] += cantidad
                asegurar(para)
                if para:
                    saldos[para] -= cantidad
            continue
        asegurar(reg.get('conductor'))
        for p in reg.get('pasajeros', []):
            asegurar(p)
        total = len(reg['pasajeros']) + 1
        if reg['dinero'] > 0 and len(reg['pasajeros']) > 0:
            deuda = reg['dinero'] / total
            saldos[reg['conductor']] -= deuda * len(reg['pasajeros'])
            for p in reg['pasajeros']:
                saldos[p] += deuda
    csv = 'Persona,Saldo (€)\n'
    for p, s in saldos.items():
        csv += f'{p},{s:.2f}\n'

    # --- Cálculo de pagos mínimos tipo Tricount ---
    deudores = []
    acreedores = []
    for p, s in saldos.items():
        if round(s, 2) < 0:
            deudores.append([p, round(-s, 2)])
        elif round(s, 2) > 0:
            acreedores.append([p, round(s, 2)])

    pagos = []
    i, j = 0, 0
    while i < len(deudores) and j < len(acreedores):
        deudor, debe = deudores[i]
        acreedor, cobra = acreedores[j]
        pago = min(debe, cobra)
        pagos.append((deudor, acreedor, pago))
        deudores[i][1] -= pago
        acreedores[j][1] -= pago
        if abs(deudores[i][1]) < 0.01:
            i += 1
        if abs(acreedores[j][1]) < 0.01:
            j += 1

    if pagos:
        csv += '\nPagos mínimos para saldar deudas:\nDeudor,Acreedor,Cantidad (€)\n'
        for deudor, acreedor, cantidad in pagos:
            csv += f'{deudor},{acreedor},{cantidad:.2f}\n'

    csv += '\nFecha,Conductor,Pasajeros,Dinero Total,Dinero por Persona\n'
    for reg in registros:
        if reg.get('tipo') == 'liquidacion':
            if reg.get('subtipo') == 'parcial':
                csv += f"{reg['fecha']},Liquidacion Parcial,\"{reg.get('de','')}→{reg.get('para','')}\",{reg.get('cantidad',0):.2f},\n"
            elif reg.get('subtipo') == 'total':
                csv += f"{reg['fecha']},Liquidacion Total,,0.00,\n"
            continue
        if reg['dinero'] > 0 and len(reg['pasajeros']) > 0:
            total = len(reg['pasajeros']) + 1
            deuda = reg['dinero'] / total
            csv += f"{reg['fecha']},{reg['conductor']},\"{'|'.join(reg['pasajeros'])}\",{reg['dinero']:.2f},{deuda:.2f}\n"
    return csv

def save_file(repo, path, content, message):
    try:
        contents = repo.get_contents(path)
        sha = contents.sha
    except Exception:
        sha = None
    if sha:
        repo.update_file(path, message, content, sha)
    else:
        repo.create_file(path, message, content)

@app.route('/save', methods=['POST'])
def save_data():
    req = request.json
    if not req or 'data' not in req or 'token' not in req:
        return jsonify({'error': 'No data or token provided'}), 400
    data = req['data']
    token = req['token']
    if token != USR_TOKEN:
        return jsonify({'error': 'Authentication failed'}), 401
    with sync_lock:
        repo = get_github_repo()
        try:
            # Guardar datos.json
            content_str = json.dumps(data, indent=2, ensure_ascii=False)
            save_file(repo, DATA_PATH, content_str, f"Update datos.json {datetime.now().isoformat()}")
            # Guardar CSVs
            csv_viajes = generar_csv_viajes(data)
            save_file(repo, CSV_VIAJES_PATH, csv_viajes, f"Update viajes.csv {datetime.now().isoformat()}")
            csv_dinero = generar_csv_dinero(data)
            save_file(repo, CSV_DINERO_PATH, csv_dinero, f"Update dinero.csv {datetime.now().isoformat()}")
            return jsonify({'status': 'ok'})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

def calcular_pagos_minimos(saldos):
    """Calcula los pagos mínimos tipo Tricount para saldar deudas"""
    deudores = []
    acreedores = []
    for p, s in saldos.items():
        if round(s, 2) < 0:
            deudores.append([p, round(-s, 2)])
        elif round(s, 2) > 0:
            acreedores.append([p, round(s, 2)])
    
    pagos = []
    i, j = 0, 0
    while i < len(deudores) and j < len(acreedores):
        deudor, debe = deudores[i]
        acreedor, cobra = acreedores[j]
        pago = min(debe, cobra)
        pagos.append({'de': deudor, 'para': acreedor, 'cantidad': round(pago, 2)})
        deudores[i][1] -= pago
        acreedores[j][1] -= pago
        if abs(deudores[i][1]) < 0.01:
            i += 1
        if abs(acreedores[j][1]) < 0.01:
            j += 1
    return pagos

def get_file_content(repo, path):
    try:
        contents = repo.get_contents(path)
        return contents.decoded_content.decode()
    except Exception:
        return None

@app.route('/datos', methods=['GET'])
def get_datos():
    repo = get_github_repo()
    content = get_file_content(repo, DATA_PATH)
    if content:
        return Response(content, mimetype='application/json')
    return jsonify([])

@app.route('/config', methods=['GET'])
def get_config():
    repo = get_github_repo()
    content = get_file_content(repo, CONFIG_PATH)
    if content:
        try:
            return jsonify(json.loads(content))
        except Exception:
            pass
    return jsonify(config_por_defecto())

@app.route('/config', methods=['POST'])
def save_config():
    req = request.json
    if not req or 'config' not in req or 'token' not in req:
        return jsonify({'error': 'No data or token provided'}), 400
    if req['token'] != USR_TOKEN:
        return jsonify({'error': 'Authentication failed'}), 401
    config = req['config']
    if not validar_config(config):
        return jsonify({'error': 'Invalid config'}), 400
    with sync_lock:
        repo = get_github_repo()
        try:
            content_str = json.dumps(config, indent=2, ensure_ascii=False)
            save_file(repo, CONFIG_PATH, content_str, f"Update config.json {datetime.now().isoformat()}")
            return jsonify({'status': 'ok', 'config': config})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

@app.route('/csv/viajes', methods=['GET'])
def get_csv_viajes():
    repo = get_github_repo()
    content = get_file_content(repo, CSV_VIAJES_PATH)
    if content:
        return Response(content, mimetype='text/csv')
    return '', 404

@app.route('/csv/dinero', methods=['GET'])
def get_csv_dinero():
    repo = get_github_repo()
    content = get_file_content(repo, CSV_DINERO_PATH)
    if content:
        return Response(content, mimetype='text/csv')
    return '', 404

@app.route('/pagos-minimos', methods=['POST'])
def pagos_minimos():
    """Calcula y retorna los pagos mínimos para saldar deudas"""
    data = request.json
    if not data or not isinstance(data, list):
        return jsonify({'error': 'No data provided'}), 400
    
    saldos = {p['nombre']: 0 for p in PARTICIPANTES_POR_DEFECTO}

    def asegurar(nombre):
        if isinstance(nombre, str) and nombre and nombre not in saldos:
            saldos[nombre] = 0

    for reg in data:
        pasajeros = reg.get('pasajeros', [])
        total = len(pasajeros) + 1
        asegurar(reg.get('conductor'))
        for p in pasajeros:
            asegurar(p)
        if reg.get('dinero', 0) > 0 and len(pasajeros) > 0:
            deuda = reg['dinero'] / total
            saldos[reg['conductor']] -= deuda * len(pasajeros)
            for p in pasajeros:
                saldos[p] += deuda
    
    pagos = calcular_pagos_minimos(saldos)
    return jsonify({'pagos': pagos, 'saldos': saldos})

@app.route('/add', methods=['POST'])
def add_registro():
    req = request.json
    if not req or 'registro' not in req or 'token' not in req:
        return jsonify({'error': 'No data or token provided'}), 400
    if req['token'] != USR_TOKEN:
        return jsonify({'error': 'Authentication failed'}), 401
    with sync_lock:
        repo = get_github_repo()
        try:
            content = get_file_content(repo, DATA_PATH)
            registros = json.loads(content) if content else []
            registros.append(req['registro'])
            content_str = json.dumps(registros, indent=2, ensure_ascii=False)
            save_file(repo, DATA_PATH, content_str, f"Add registro {datetime.now().isoformat()}")
            save_file(repo, CSV_VIAJES_PATH, generar_csv_viajes(registros), f"Update viajes.csv {datetime.now().isoformat()}")
            save_file(repo, CSV_DINERO_PATH, generar_csv_dinero(registros), f"Update dinero.csv {datetime.now().isoformat()}")
            return jsonify({'status': 'ok', 'data': registros})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

@app.route('/delete', methods=['POST'])
def delete_registro():
    req = request.json
    if not req or 'id' not in req or 'token' not in req:
        return jsonify({'error': 'No data or token provided'}), 400
    if req['token'] != USR_TOKEN:
        return jsonify({'error': 'Authentication failed'}), 401
    with sync_lock:
        repo = get_github_repo()
        try:
            content = get_file_content(repo, DATA_PATH)
            registros = json.loads(content) if content else []
            registros = [r for r in registros if r.get('id') != req['id']]
            content_str = json.dumps(registros, indent=2, ensure_ascii=False)
            save_file(repo, DATA_PATH, content_str, f"Delete registro {req['id']} {datetime.now().isoformat()}")
            save_file(repo, CSV_VIAJES_PATH, generar_csv_viajes(registros), f"Update viajes.csv {datetime.now().isoformat()}")
            save_file(repo, CSV_DINERO_PATH, generar_csv_dinero(registros), f"Update dinero.csv {datetime.now().isoformat()}")
            return jsonify({'status': 'ok', 'data': registros})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

@app.route('/edit', methods=['POST'])
def edit_registro():
    req = request.json
    if not req or 'registro' not in req or 'token' not in req:
        return jsonify({'error': 'No data or token provided'}), 400
    if req['token'] != USR_TOKEN:
        return jsonify({'error': 'Authentication failed'}), 401
    with sync_lock:
        repo = get_github_repo()
        try:
            content = get_file_content(repo, DATA_PATH)
            registros = json.loads(content) if content else []
            idx = next((i for i, r in enumerate(registros) if r.get('id') == req['registro']['id']), None)
            if idx is not None:
                registros[idx] = req['registro']
            else:
                registros.append(req['registro'])
            content_str = json.dumps(registros, indent=2, ensure_ascii=False)
            save_file(repo, DATA_PATH, content_str, f"Edit registro {req['registro']['id']} {datetime.now().isoformat()}")
            save_file(repo, CSV_VIAJES_PATH, generar_csv_viajes(registros), f"Update viajes.csv {datetime.now().isoformat()}")
            save_file(repo, CSV_DINERO_PATH, generar_csv_dinero(registros), f"Update dinero.csv {datetime.now().isoformat()}")
            return jsonify({'status': 'ok', 'data': registros})
        except Exception as e:
            return jsonify({'error': str(e)}), 500

@app.route('/verify-token', methods=['POST'])
def verify_token():
    req = request.json
    if not req or 'token' not in req:
        return jsonify({'valid': False}), 400
    token = req['token']
    if token == USR_TOKEN:
        return jsonify({'valid': True})
    return jsonify({'valid': False})

if __name__ == '__main__':
    port = int(os.environ.get('PORT', 5000))
    app.run(host='0.0.0.0', port=port)

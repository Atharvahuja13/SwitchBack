"""Provision only a new Switchback-owned database; never reset an existing one."""
import json
import os
from pathlib import Path
import subprocess
import sys

sys.path.insert(0, os.getcwd())

import psycopg2
from psycopg2 import sql

config = Path(os.environ['SWITCHBACK_CONFIG_DIR']).resolve()
credentials = config / 'playground-credentials.json'
marker = config / 'provisioning-state.json'
database = os.environ['SWITCHBACK_POSTGRES_DATABASE']
if not database.startswith('switchback_'):
    raise RuntimeError('Provisioning requires a dedicated switchback_ database.')
if credentials.exists():
    print('Existing sandbox credentials preserved.')
    sys.exit(0)

connection = psycopg2.connect(dbname='postgres', user=os.environ['USER'], host='127.0.0.1', port=55432)
connection.autocommit = True
with connection.cursor() as cursor:
    cursor.execute('SELECT 1 FROM pg_database WHERE datname = %s', (database,))
    exists = cursor.fetchone() is not None
    if exists:
        if not marker.exists() or json.loads(marker.read_text()) != {'database': database, 'owner': 'switchback-native-setup'}:
            raise RuntimeError('Database already exists without a Switchback provisioning marker; refusing to modify it.')
    else:
        # Claim a newly created database before applying upstream migrations.
        ownership = {'database': database, 'owner': 'switchback-native-setup'}
        if marker.exists():
            if json.loads(marker.read_text()) != ownership:
                raise RuntimeError('Provisioning marker belongs to a different database.')
        else:
            with marker.open('x') as output:
                os.chmod(marker, 0o600)
                json.dump(ownership, output)
        cursor.execute(sql.SQL('CREATE DATABASE {}').format(sql.Identifier(database)))
connection.close()

with (config / 'provisioning.log').open('a') as log:
    os.chmod(config / 'provisioning.log', 0o600)
    subprocess.run([sys.executable, 'manage.py', 'migrate', '--noinput'], stdout=log, stderr=log, check=True)

import django
django.setup()
from django.db import transaction
from api_keys.models import MasterAPIKey
from environments.models import Environment, EnvironmentAPIKey
from features.models import Feature, FeatureState
from organisations.models import Organisation
from projects.models import Project

with transaction.atomic():
    organisation, _ = Organisation.objects.get_or_create(name='Switchback managed sandbox')
    project, _ = Project.objects.get_or_create(organisation=organisation, name='Switchback samples')
    environment, _ = Environment.objects.get_or_create(project=project, name='Switchback Sandbox')
    for name, enabled in {'checkout_v2': True, 'tax_summary': False, 'inline_comments': True, 'mention_delivery': False}.items():
        feature, _ = Feature.objects.get_or_create(project=project, name=name, defaults={'default_enabled': enabled})
        FeatureState.objects.filter(environment=environment, feature=feature, identity=None, feature_segment=None).update(enabled=enabled)
    server_key = EnvironmentAPIKey.objects.create(environment=environment, name='Switchback SDK')
    _, management_key = MasterAPIKey.objects.create_key(organisation=organisation, name='Switchback local management', is_admin=True)
    values = {'apiUrl': 'http://127.0.0.1:8000', 'environmentKey': environment.api_key, 'serverEnvironmentKey': server_key.key, 'managementKey': management_key}
    # The file remains private even if provisioning is interrupted.
    temporary = config / 'playground-credentials.pending'
    with temporary.open('w') as output:
        os.chmod(temporary, 0o600)
        json.dump(values, output)
os.replace(temporary, credentials)
print('Dedicated Flagsmith sandbox provisioned with four real sample flags.')

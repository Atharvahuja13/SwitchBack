"""Configure real remote values and a trait-targeted segment in our sandbox."""
import json
import os
from pathlib import Path
import sys

sys.path.insert(0, os.getcwd())
import django
django.setup()
from django.db import transaction
from environments.models import Environment
from features.models import Feature, FeatureSegment, FeatureState
from segments.models import Segment, SegmentRule, Condition
from flag_engine.segments.constants import EQUAL

config = Path(os.environ['SWITCHBACK_CONFIG_DIR'])
credentials = json.loads((config / 'playground-credentials.json').read_text())
with transaction.atomic():
    environment = Environment.objects.get(api_key=credentials['environmentKey'])
    if environment.name != 'Switchback Sandbox':
        raise RuntimeError('Audience setup only configures the dedicated Switchback Sandbox.')
    feature = Feature.objects.get(project=environment.project, name='checkout_v2')
    baseline = FeatureState.objects.get(environment=environment, feature=feature, identity=None, feature_segment=None)
    standard = json.dumps({'taxRate': 0.09, 'delivery': 'Standard delivery'}, separators=(',', ':'))
    preview = json.dumps({'taxRate': 0.05, 'delivery': 'Preview delivery'}, separators=(',', ':'))
    value = baseline.feature_state_value
    if value.value != standard:
        value.set_value(standard, 'string')
        value.save()
    rules = [{'type': 'ALL', 'conditions': [{'property': 'switchback_cohort', 'operator': EQUAL, 'value': 'qa', 'description': 'Synthetic preview audience'}]}]
    segment, _ = Segment.objects.get_or_create(project=environment.project, name='Switchback preview QA', defaults={'description': 'Synthetic sample audience, not an authorization boundary', 'rules_data': rules})
    if segment.rules_data != rules:
        segment.rules_data = rules
        segment.save()
    rule, _ = SegmentRule.objects.get_or_create(segment=segment, type='ALL')
    Condition.objects.get_or_create(rule=rule, property='switchback_cohort', operator=EQUAL, value='qa')
    feature_segment, _ = FeatureSegment.objects.get_or_create(feature=feature, environment=environment, segment=segment)
    override, _ = FeatureState.objects.get_or_create(feature=feature, environment=environment, feature_segment=feature_segment, identity=None, defaults={'enabled': True})
    if not override.enabled:
        override.enabled = True
        override.save()
    value = override.feature_state_value
    if value.value != preview:
        value.set_value(preview, 'string')
        value.save()
print('Configured genuine Flagsmith remote checkout values and synthetic QA segment.')

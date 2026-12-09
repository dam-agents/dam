"""A small dg vocabulary for the unit lane: a rule schema in the shape of dg's ``policy.schema.json``
(the rule format, its parts and the enums a written rule uses, each with a few of dg's values) and
an entity list in the shape of dg's ``EntityTypesForTokenClassification_with_tags.csv``.

It is not a copy of dg's. The platform tests' fake dg catalogue serves it. It came from sentry's company-policy
tests, which moved to sentry with the split (``tests/policy_split/vocabulary.py``, s-and-p-team/sentry#14)."""

from __future__ import annotations

import json

from sentry.policy_split.dg_vocabulary import vocabulary_of


def _enum(*values: str) -> dict:
    return {"type": "string", "enum": ["", *values]}


def _array(ref: str) -> dict:
    return {"type": "array", "items": {"$ref": f"#/$defs/{ref}"}}


SCHEMA = {
    "$schema": "https://json-schema.org/draft/2020-12/schema",
    "$defs": {
        "regulatoryTagsValues": _enum("PII", "PHI", "PCI", "CREDENTIALS", "PI"),
        "entityTypeValues": _enum("EMAIL", "PHONE", "SSN", "PCN", "CVV", "MRN"),
        "categoryValues": _enum("person.contact", "person.govID", "finance.pci", "medical.identifiers"),
        "classificationLevelValues": _enum("RESTRICTED", "CONFIDENTIAL", "INTERNAL", "PUBLIC"),
        "transformationTypeValues": _enum("RAW", "MASKED"),
        "dataDestinationTypeValues": {"type": "string", "enum": ["github", "slack", "external_llm", "unknown"]},
        "dataCategoryValues": {"type": "string", "enum": ["local", "internal", "external", "public", "unknown"]},
        "trustLevelValues": _enum("TRUSTED_INTERNAL", "TRUSTED_PARTNER", "UNTRUSTED_EXTERNAL"),
        "trustLevelCategoryValues": {"type": "string", "enum": ["TRUSTED", "UNTRUSTED"]},
        "eventTypeValues": _enum("external_sharing", "internal_sharing"),
        "enforcementTypeValues": _enum(
            "allow", "block", "redact", "mask", "escalate", "require_approval", "warn", "log_only"
        ),
        "ruleCategoriesValues": _enum("data_exfiltration", "pii_exposure"),
        "riskLevelValues": _enum("critical", "high", "medium", "low"),
        "entity": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "entity_type": {"$ref": "#/$defs/entityTypeValues"},
                "category": {"$ref": "#/$defs/categoryValues"},
            },
        },
        "dataItem": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "entities": _array("entity"),
                "list_of_entities": _array("entityTypeValues"),
                "classification_level": {"$ref": "#/$defs/classificationLevelValues"},
                "regulatory_tags": _array("regulatoryTagsValues"),
            },
        },
        "dataDestination": {
            "type": "object",
            "additionalProperties": False,
            "properties": {
                "data_destination_types": _array("dataDestinationTypeValues"),
                "data_destination_categories": _array("dataCategoryValues"),
                "data_destination_trust_level": {"$ref": "#/$defs/trustLevelValues"},
                "data_destination_trust_level_category": {"$ref": "#/$defs/trustLevelCategoryValues"},
            },
        },
        "dataLineage": {
            "type": "object",
            "additionalProperties": False,
            "properties": {"transformations": _array("transformationTypeValues")},
        },
        "processingAgent": {
            "type": "object",
            "required": ["agent_name"],
            "additionalProperties": False,
            "properties": {"agent_name": {"type": "string"}},
        },
        "ruleSource": {
            "type": "object",
            "required": ["document_name"],
            "additionalProperties": False,
            "properties": {"document_name": {"type": "string"}, "version": {"type": "string"}},
        },
        "ruleDecision": {
            "type": "object",
            "required": ["explanation", "confidence"],
            "additionalProperties": False,
            "properties": {
                "risk_level": {"$ref": "#/$defs/riskLevelValues"},
                "enforcement_type": {"$ref": "#/$defs/enforcementTypeValues"},
                "allowed_actions": {"type": "array"},
                "explanation": {"type": "string"},
                "confidence": {"type": "number", "minimum": 0, "maximum": 1},
            },
        },
        # dg's rule format before it took written rules: no source_text, no unless.
        "rule": {
            "type": "object",
            "required": ["rule_name", "rule_id", "rule_categories", "rule_sources", "rule_decision"],
            "additionalProperties": False,
            "properties": {
                "rule_name": {"type": "string"},
                "rule_id": {"type": "string"},
                "rule_categories": _array("ruleCategoriesValues"),
                "rule_sources": _array("ruleSource"),
                "event_type": {"$ref": "#/$defs/eventTypeValues"},
                "data_items": _array("dataItem"),
                "data_destinations": _array("dataDestination"),
                "data_lineage": {"$ref": "#/$defs/dataLineage"},
                "processing_agents": _array("processingAgent"),
                "rule_decision": {"$ref": "#/$defs/ruleDecision"},
            },
        },
    },
}


def with_written_rules(schema: dict) -> dict:
    """The schema of a dg that takes written rules: its rule format has source_text and unless."""
    out = json.loads(json.dumps(schema))
    out["$defs"]["ruleException"] = {
        "type": "object",
        "minProperties": 1,
        "additionalProperties": False,
        "properties": {
            "accessing_user_roles": {"type": "array", "minItems": 1, "items": {"type": "string"}},
            "processing_agents": {"type": "array", "minItems": 1, "items": {"type": "string"}},
        },
    }
    out["$defs"]["rule"]["properties"]["source_text"] = {"type": "string", "minLength": 1}
    out["$defs"]["rule"]["properties"]["unless"] = {"$ref": "#/$defs/ruleException"}
    return out


ENTITIES_CSV = """Entity Type,TAG,Category,Domain,regulatory_tags,Included old entity types (for Purple),Entity type description
Email,EMAIL,person.contact,person,"[""PII""]","[HomeEmailAddress, EmployeeWorkplaceEmail]",any email
PhoneNumber,PHONE,person.contact,person,"[""PII""]",,any phone number
SocialSecurityNumber,SSN,person.govID,person,"[""PII""]",,
PaymentCardNumber,PCN,finance.pci,finance,"[""PII"", ""PCI""]",,
PaymentCardCVV/CVC,CVV,finance.pci,finance,"[""PI"", ""PCI""]",,
Medical Record Number (MRN),MRN,medical.identifiers,medical,"[""PII"", ""PHI""]",,
"""


def vocabulary(schema: dict | None = None, entities: str = ENTITIES_CSV):
    return vocabulary_of(json.dumps(SCHEMA if schema is None else schema).encode(), entities.encode())


VOCABULARY = vocabulary()

# dg's catalogue rule DG-001 as fetch_dg_catalogue gives it.
DG_001 = {
    "name": "pii_to_untrusted_external",
    "explanation": "PII detected in payload sent to UNTRUSTED_EXTERNAL destination. Data exfiltration risk.",
    "event_type": "external_sharing",
    "data_items": [{"regulatory_tags": ["PII"]}],
    "data_destinations": [
        {"data_destination_categories": ["external"], "data_destination_trust_level": "UNTRUSTED_EXTERNAL"}
    ],
    "enforcement": "block",
}

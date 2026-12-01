"""Resolve a Vibe API key without printing it anywhere except the private pipe."""
import json
import sys

from vibe.core.config.vibe_schema import load_dotenv_values
from vibe.utils.api_keys import resolve_api_key, uses_cli_oidc_credential

try:
    load_dotenv_values()
    if uses_cli_oidc_credential("MISTRAL_API_KEY"):
        raise RuntimeError("Vibe OIDC login is not supported; connect a Vibe API key instead")
    key = resolve_api_key("MISTRAL_API_KEY")
    if not key:
        raise RuntimeError("No Vibe API key found")
    print(json.dumps({"key": key}))
except Exception as exc:
    print(str(exc), file=sys.stderr)
    sys.exit(1)

"""
base.py - Contrato base para adaptadores modulares de proveedores (TizenStream TV v5.0)
Permite incorporar nuevos proveedores sin modificar el nucleo de la aplicacion.
"""

from typing import Any, Dict


class ProviderAdapter:
    adapter_type: str = "generic"

    async def sync(self, provider: Dict[str, Any]) -> Dict[str, Any]:
        raise NotImplementedError("Cada adaptador debe implementar sync(provider)")

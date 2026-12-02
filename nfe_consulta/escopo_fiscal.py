"""Identifica a NF-e de emissão própria pela chave, não pelo titular do NSU."""
import re


def nfe_propria(chave: str, cnpj: str) -> bool:
    return bool(re.fullmatch(r"[0-9]{44}", chave) and chave[6:22] == cnpj + "55")


def nfe_propria_sql(chave: str = "chave", cnpj: str = "?") -> str:
    """Predicado para colunas/expressões SQL internas e CNPJ parametrizado."""
    return (f"SUBSTR({chave}, 7, 16) = ({cnpj} || '55') "
            f"AND LENGTH({chave}) = 44 AND {chave} NOT GLOB '*[^0-9]*'")

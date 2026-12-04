# Atlas DFE em C# — candidata da PR #20

- Consulta com filtros, eventos, CC-e, CT-e vinculados e exportações Excel.
- Emissão com importação XML/ZIP, relatórios e sincronização por API. A sincronização dos emissores fica na aba Emissão.
- Receptores de XML separados para Emissão e Recebimento, com chave e escopo fiscal próprios.
- Migração do SQLite ou SQLCipher para PostgreSQL, com conferência de dados, cursor, fila e respostas pendentes.
- Coleta SEFAZ com agenda, recuperação NSU e retomada após resposta inválida.
- Perfis Consulta, Fiscal e Administrador, com exportação e download de XML restritos a Fiscal e Administrador.
- Perfil Docker Compose de produção com HTTPS, verificação de prontidão, backup e restauração isolada.

## Homologação antes da virada

1. Teste o ZIP em Docker com `bash infra/smoke-prd.sh`.
2. Importe uma cópia autorizada do legado em homologação. Compare Consulta, Emissão e Excel com o Python e confira o último NSU.
3. Restaure um backup do PostgreSQL e das chaves em um projeto separado.
4. Se a instalação usar coleta automática, teste a SEFAZ com certificado autorizado antes de ativar o agendador.

A aplicação pode operar com bases já importadas e entrada de XML enquanto a coleta está desativada. Para testar a SEFAZ por replay, use os dados de homologação descritos no guia.

[Instalação e migração](docs/implantacao-atlas.md) · [Paridade com o Python](docs/paridade-atlas-python.md) · [Benchmark da API](docs/benchmark-atlas-csharp.md)

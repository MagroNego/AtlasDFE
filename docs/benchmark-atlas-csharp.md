# Benchmark HTTP da candidata C#

O [script de benchmark](../tests/benchmarks/atlas_http.py) sobe a API compilada e
um PostgreSQL descartável em loopback. Ele cria notas sintéticas na Consulta e na
Emissão, autentica uma conta de teste e mede o HTTP com o corpo inteiro. As
requisições validam a quantidade de notas esperada, a posição da página e as
quatro abas do XLSX com mil notas.

## Reproduzir

Use Linux com SDK .NET 10, Python 3 e os binários do PostgreSQL 18 no `PATH`.
Execute com um usuário comum na raiz do repositório.

```bash
dotnet restore --locked-mode
dotnet build -c Release --no-restore
python3 tests/benchmarks/atlas_http.py backend/Atlas.Api/bin/Release/net10.0/Atlas.Api.dll
```

O padrão mede 10 mil e 100 mil notas por módulo. Cada cenário tem três
requisições de aquecimento, 30 amostras para listagens e 10 para XLSX.
A Consulta concorrente usa quatro clientes simultâneos. As demais medições são
sequenciais. A saída JSON traz p50 e p95 em milissegundos.

A medição cobre a API, a consulta ao banco e a geração da resposta. A
homologação de produção inclui a rede, o armazenamento e os dados da instalação.

## Resultados da candidata

Comparação com o head original da PR #20 (`94a1b36`). A candidata foi
medida em `582eec4`, com o mesmo código da aplicação desta revisão.
Ambas foram compiladas em Release no mesmo ambiente Linux x86-64,
com SDK .NET 10.0.404, PostgreSQL 18.6 e dois processadores disponíveis
para a API. Os testes usaram o mesmo conjunto de dados em cada tamanho.

| Notas por módulo | Cenário | Base p50 / p95 (ms) | Candidata p50 / p95 (ms) |
| ---: | --- | ---: | ---: |
| 10 mil | Consulta por número | 6,12 / 12,92 | 5,88 / 8,16 |
| 10 mil | Consulta por período | 55,13 / 74,49 | 7,03 / 10,27 |
| 10 mil | Consulta por período, quatro clientes | 54,11 / 80,81 | 9,14 / 13,66 |
| 10 mil | Consulta por período, página profunda | 72,84 / 83,21 | 47,30 / 56,38 |
| 10 mil | Emissão por período | 5,14 / 5,74 | 5,97 / 6,65 |
| 10 mil | XLSX de Emissão, mil notas | 308,27 / 339,22 | 373,66 / 421,44 |
| 100 mil | Consulta por número | 3,19 / 3,65 | 3,48 / 4,08 |
| 100 mil | Consulta por período | 510,71 / 549,45 | 4,32 / 5,01 |
| 100 mil | Consulta por período, quatro clientes | 515,16 / 557,72 | 7,12 / 10,13 |
| 100 mil | Consulta por período, página profunda | 638,78 / 672,51 | 407,06 / 427,09 |
| 100 mil | Emissão por período | 3,42 / 4,05 | 3,20 / 3,52 |
| 100 mil | XLSX de Emissão, mil notas | 122,33 / 184,64 | 115,44 / 125,90 |

O filtro por período teve o maior ganho. A página profunda ainda chegou a
427 ms no p95 com 100 mil notas. O XLSX ficou mais lento na execução de 10 mil
notas e mais rápido na de 100 mil, ambas com exportação de mil linhas de notas.
São dez amostras por tamanho para XLSX, com aquecimento de apenas três requisições.

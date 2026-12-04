# Atlas DFE — Simular SEFAZ sem certificado

Crie um banco PostgreSQL separado chamado `atlas_demo` e configure a conexão local
em `ConnectionStrings__Database`. A API usa o CNPJ fictício abaixo para o cenário.

```bash
export Atlas__Cnpj=00000000000001
dotnet run --project backend/Atlas.Api -- --migrate
dotnet run --project backend/Atlas.Api -- --simular-sefaz
```

O comando aplica dois lotes SOAP sintéticos. A distribuição grava a NF-e 97301
com NSU 2 e a recuperação aplica a confirmação de operação do NSU 1, mantendo o
cursor em 2. A NF-e e o evento ficam disponíveis na aba Consulta ao iniciar o
Atlas com a mesma conexão e o mesmo CNPJ. A repetição do comando usa o replay
idempotente e o comando executa localmente, sem consultar a SEFAZ.

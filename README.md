# Atlas DFE

Consulta e operação fiscal de NF-e em ASP.NET Core, PostgreSQL e Next.js. A aplicação importa o histórico do Atlas anterior, sincroniza DF-e e mantém a fila de recuperação NSU. Inclui Emissão, receptor de XML, relatórios Excel, Aging List e administração de contas.

[Notas da versão candidata](RELEASE_NOTES.md) · [Paridade com o Python](docs/paridade-atlas-python.md) · [Benchmark da API](docs/benchmark-atlas-csharp.md)

## Instalação

Use Docker Desktop no Windows ou Docker Engine com Compose v2 no Linux. Configure o CNPJ e os segredos conforme o [guia de instalação e migração](docs/implantacao-atlas.md). A interface local fica em [localhost:3001](http://localhost:3001).

A coleta automática começa desativada. Para a virada, importe a base final do Atlas anterior, confirme o cursor e teste a comunicação com a SEFAZ usando o certificado da instalação. Conclua a migração do histórico da Emissão antes de importar XMLs ou ativar a entrada por API na nova base.

A API expõe `/health` para verificar o processo e `/ready` para verificar a
conexão com o PostgreSQL e as migrações. O Compose aguarda a API ficar pronta
antes de iniciar o frontend.

## Implantação com HTTPS

Para PRD, use o Compose v2 atualizado e carregue `compose.prd.yml` junto
ao arquivo padrão. O Caddy publica apenas HTTPS. O PostgreSQL, a API e o
frontend ficam na rede privada do Compose. O perfil de PRD usa um projeto
separado, chamado `atlas-dfe-prd`, com seus próprios volumes.

Configure no `.env` o `ATLAS_CNPJ`, o `ATLAS_PRD_HOST` e os caminhos
`ATLAS_PRD_TLS_CERT` e `ATLAS_PRD_TLS_KEY` para o certificado com a cadeia
PEM e a chave privada HTTPS do hostname. Mantenha o arquivo de senha do
PostgreSQL usado nas migrações. Em uma instalação nova ou já existente, crie
uma segunda senha só para a API em `secrets/postgres-runtime-password`
(ou aponte `ATLAS_RUNTIME_DB_PASSWORD_FILE` para outro arquivo):

```bash
mkdir -p secrets
chmod 700 secrets
if [ ! -s secrets/postgres-runtime-password ]; then
  (umask 077; openssl rand -hex 32 > secrets/postgres-runtime-password)
fi
chmod 444 secrets/postgres-runtime-password
```

O serviço `db-permissions` prepara o papel restrito após as migrações. A API
recebe somente o arquivo da segunda senha. Para atualizações de PRD, faça
backup antes de subir e preserve o volume e a senha de migração existentes.
Se alterar a senha da API, recrie `db-permissions` e `api` para aplicar a troca.
Para acesso pela rede, defina `ATLAS_PRD_BIND_IP` com o IP do
servidor nessa rede e aponte o DNS do hostname para ele. O padrão é publicar
em `127.0.0.1`.

```bash
docker compose -f docker-compose.yml -f compose.prd.yml up -d --build
```

Use os dois arquivos também ao rodar comandos administrativos nessa instalação.
Se a sub-rede do Compose colidir com a rede do host, configure
`ATLAS_PRD_SUBNET` e um `ATLAS_PRD_PROXY_IP` dentro dela. O certificado HTTPS
é o da interface do Atlas. As credenciais SEFAZ são configuradas à parte.
Ao renovar o certificado HTTPS, recrie o serviço `proxy` para carregar os novos arquivos.

Para testar a instalação em Linux, execute `bash infra/smoke-prd.sh` com
Docker Compose, OpenSSL, curl e Python 3. O teste usa um banco descartável,
um certificado HTTPS temporário e uma porta livre em loopback. Ele verifica a
migração, a prontidão da API, a interface e o login administrativo. O CI executa
esse teste a partir do ZIP que será publicado.

## Backup e restauração em PRD

O backup inclui o PostgreSQL e o volume de chaves do Atlas. O banco contém os XMLs,
as contas e o cursor da SEFAZ. As chaves desbloqueiam o certificado A1 e as
credenciais dos emissores cadastrados no Atlas.

No Linux, execute na raiz do projeto com os serviços `db` e `api` em execução.

```bash
bash infra/backup-prd.sh backup "$HOME/backups/atlas-$(date +%Y%m%d-%H%M%S)"
```

Passe o nome do projeto como terceiro argumento se a instalação usar outro nome
além de `atlas-dfe-prd`. Guarde uma cópia criptografada em outro local com acesso
restrito. Preserve à parte o `.env`, as duas senhas do PostgreSQL, o certificado e a
chave HTTPS, e qualquer certificado SEFAZ configurado por arquivo externo.
Registre a versão do Atlas usada na cópia.

Para testar a restauração, use a mesma versão do Atlas e configure o Compose de PRD
com um projeto novo. Se executar no mesmo servidor com PRD ativa, defina uma
`ATLAS_PRD_SUBNET` livre e ajuste `ATLAS_PRD_PROXY_IP` para essa sub-rede.
Use somente cópias de origem confiável.

```bash
bash infra/backup-prd.sh restore "$HOME/backups/atlas-20261204-150000" atlas-dfe-recuperacao
docker compose -p atlas-dfe-recuperacao -f docker-compose.yml -f compose.prd.yml exec -T db \
  psql -U atlas -d atlas -c "SELECT count(*) FROM emissao_notas" \
  -c "SELECT count(*) FROM atlas_receptor_notas" \
  -c "SELECT cnpj, ult_nsu, max_nsu FROM sefaz_estado"
```

Confira se o volume de notas e o cursor correspondem ao ponto recuperado.
A restauração inicia somente o PostgreSQL, para que o teste não dispare consultas
fiscais, sincronizações ou e-mails. Para assumir a operação, pare a instância
anterior, confira o CNPJ e a configuração de rede e suba o projeto restaurado com
os mesmos arquivos e o mesmo `-p`. Confirme o login, o último NSU e o download de
um XML. Se alguma etapa da restauração falhar, confira o erro antes de repetir com
um projeto novo.

## Sincronização por API na Emissão

Autorize a origem HTTPS que serve os XMLs do emissor na configuração do Atlas.
No Compose, defina `ATLAS_EMISSAO_API_ORIGEM_1=https://emissor.exemplo.br` no
`.env`. Use as variáveis terminadas em `_2` e `_3` para outras origens.
Na execução direta, as variáveis correspondentes são `EmissaoApi__Origens__0`,
`EmissaoApi__Origens__1` e `EmissaoApi__Origens__2`.

Após aplicar as migrações, abra **Emissão → Sincronização por API** como
administrador. Escolha o emissor e informe a URL completa de download, o tipo
de autenticação e a chave de API. Use **Sincronizar agora** ou habilite a
sincronização automática a cada 15 minutos.

A URL precisa aceitar GET autenticado por Bearer ou `X-API-Key` e responder
com HTTP 200 e o XML de uma NF-e própria ou um ZIP contendo os XMLs, ou com
HTTP 204 quando não houver arquivo disponível. Para instalações do Synchro
DFE ou MasterSaf com SOAP, JSON ou outro formato, a URL deve apontar para um
adaptador com esse contrato. Cada lote tem limite de 64 MiB e reutiliza a
validação e o histórico da importação de Emissão.

## Receptor de XML

Aplique as migrações e abra **Configurar receptor** em **Emissão → XMLs recebidos por API**
ou em **Recebimento**. Cada fluxo tem uma URL e uma chave próprias. O administrador
gera, substitui ou revoga a chave na tela. Copie a chave ao gerar e configure-a no emissor,
ERP ou integrador. Use o endereço HTTPS do Atlas que o sistema de origem consegue alcançar.

| Fluxo | Rota POST | Escopo |
| --- | --- | --- |
| Emissão | `/api/receptor-xml/emissao` | CNPJ emitente igual ao do Atlas. Arquiva o XML e publica a nota em Emissão. |
| Recebimento | `/api/receptor-xml/recebimento` | CNPJ do Atlas como destinatário e outro CNPJ como emitente. Arquiva o XML em Recebimento. |

O corpo deve conter um único `nfeProc` de NF-e modelo 55 de até 8 MiB. Envie
`Content-Type: application/xml` e `Authorization: Bearer <chave>`. O Atlas confere
a chave da nota, o CNPJ e a autorização declarada no protocolo de produção.
A origem deve entregar documentos confiáveis. O receptor arquiva o XML recebido sem
consultar a SEFAZ para validar a assinatura ou a situação atual.

A API retorna `201` no primeiro recebimento, `200` no reenvio do mesmo arquivo,
`409` se já houver um XML diferente com a mesma chave e `422` para documento
inválido ou fora do escopo. Os perfis Fiscal e Administrador podem consultar e
baixar o XML original na caixa correspondente.

## Desenvolvimento

Requisitos: SDK .NET 10 indicado em `global.json`, Node.js 24 e PostgreSQL 18. Execute na raiz do repositório:

```bash
dotnet restore --locked-mode
dotnet build --no-restore
dotnet run --project backend/Atlas.Api -- --migrate
dotnet run --project backend/Atlas.Api -- --urls http://127.0.0.1:5080
```

Em outro terminal, execute `npm ci` e `npm run dev` em `frontend`. A API usa `ConnectionStrings__Database` e `Atlas__Cnpj` definidos no ambiente. Os comandos de teste e as opções de operação estão no guia.

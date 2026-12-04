# Instalação e migração do Atlas DFE

A nova Consulta usa Next.js e TypeScript no frontend. O backend usa ASP.NET Core 10 com os projetos `Atlas.Api`, `Atlas.Domain` e `Atlas.Infrastructure`. A aplicação abre a mesma origem para a interface e a API, usa sessão Identity e grava suas tabelas no PostgreSQL com migrações EF Core.

A busca aceita número da NF-e ou chave de acesso. Ela mostra eventos, CC-e, vínculos CT-e e a situação de cancelamento da cópia local. A tela informa quando houve a última importação. Várias notas com o mesmo número aparecem como resultados separados.

O importador lê um snapshot consistente do SQLite ou SQLCipher e substitui, em uma transação, a cópia de Consulta daquele CNPJ no PostgreSQL. O comando em C# preserva os eventos, os vínculos CT-e, as CC-e e a situação de cancelamento da origem. A origem continua sendo o banco operacional, com seu próprio cursor, fila, respostas pendentes e agendamento. A nova versão já oferece sincronização SEFAZ, Emissão, importação de XML e exportações de Emissão e Manifestação. A virada operacional ainda depende da validação com a base e o certificado da empresa.

## Homologação e produção

O [README](../README.md#implantação-com-https) descreve o Compose de produção
com HTTPS e o [procedimento de backup e restauração](../README.md#backup-e-restauração-em-prd).
Use os dois arquivos Compose também ao criar o primeiro administrador de produção.

Homologue o ZIP em Docker com `bash infra/smoke-prd.sh` antes de instalar.
Em uma base separada, confira os relatórios e o cursor após importar uma cópia
autorizada do legado. Para a primeira coleta em produção, siga a transferência
de estado deste guia.

### Operação sem certificado fiscal

Com a agenda SEFAZ desativada, a instalação aceita histórico importado, XML/ZIP e
XML pela API. A sincronização por API de emissor fica em Emissão. Para testar
interpretação de retornos sem consultar a SEFAZ, use o replay em uma base de teste.

Quando a TI mantém o certificado fora de contêineres, o comando C# de sincronização
pode rodar em um host autorizado com acesso privado ao mesmo PostgreSQL. Configure
o agendamento nesse host, preserve o mesmo CNPJ e deixe o agendador do contêiner
desativado. Valide a identidade de execução, o acesso ao certificado e o fluxo com a
SEFAZ antes da virada.

## Executar localmente no Windows

Requer Docker Desktop e PowerShell 7. Execute na raiz do repositório.

```powershell
$env:ATLAS_CNPJ = Read-Host 'CNPJ com 14 dígitos'
if (-not (Test-Path secrets/postgres-password)) {
    [IO.File]::WriteAllText(
        (Join-Path (Get-Location) 'secrets/postgres-password'),
        [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
    )
}
docker compose up -d --build
$env:Bootstrap__Email = Read-Host 'E-mail de acesso'
$env:Bootstrap__Password = [Net.NetworkCredential]::new('', (Read-Host 'Senha de acesso' -AsSecureString)).Password
try { docker compose run --rm -e Bootstrap__Email -e Bootstrap__Password api --bootstrap-admin }
finally { Remove-Item Env:Bootstrap__Email, Env:Bootstrap__Password }
```

Abra [localhost:3001](http://localhost:3001). O administrador inicial é criado uma vez, com e-mail e senha de pelo menos 12 caracteres, incluindo maiúscula, minúscula, número e símbolo. Esse login pertence à nova Consulta.

## Importar uma cópia do histórico

No Atlas, abra **Administração → Migração do banco**. Selecione uma cópia independente do SQLite ou SQLCipher de até 60 MiB, informe a senha se for criptografada e confirme com `MIGRAR`. Confira o resultado em **Administração → Migração do banco → Integridade da migração**. Para arquivos maiores, use o comando abaixo.

O importador usa o SDK .NET 10 definido em `global.json`. Execute na raiz do repositório, com o PostgreSQL do Compose em execução. Use o mesmo `ATLAS_CNPJ` da configuração do Compose.

```powershell
$env:Atlas__Cnpj = $env:ATLAS_CNPJ
$senhaPg = (Get-Content -Raw secrets/postgres-password).Trim()
$portaPg = if ($env:ATLAS_DB_PORT) { $env:ATLAS_DB_PORT } else { '55432' }
$env:ConnectionStrings__Database = "Host=127.0.0.1;Port=$portaPg;Database=atlas;Username=atlas;Password=$senhaPg"
$env:Atlas__LegacyPassword = [Net.NetworkCredential]::new('', (Read-Host 'Senha do SQLCipher (Enter para SQLite)' -AsSecureString)).Password
try { dotnet run --project backend/Atlas.Api -- --importar-historico 'C:\caminho\nfe_manifestacoes_seguro.db' }
finally { Remove-Item Env:ConnectionStrings__Database, Env:Atlas__LegacyPassword -ErrorAction SilentlyContinue; Remove-Variable senhaPg }
```

O importador recebe a senha pela variável `Atlas__LegacyPassword` ou por um arquivo privado apontado por `Atlas__LegacyPasswordFile`. Para SQLite sem criptografia, deixe ambas ausentes. Pode ser executado de novo para atualizar a cópia. Para conferir a importação, pesquise uma NF-e com sequência de eventos conhecida, outra cancelada e um número que aparece em mais de uma série. Compare com a Consulta do Atlas atual. Vá para a migração das rotinas de escrita depois de validar a equivalência com a sua base.

O Compose desta etapa abre a interface e a porta de importação apenas em loopback. Para diagnosticar a inicialização, use `docker compose logs migrate api frontend`.

## Executar no CachyOS

Com o Docker e o Compose disponíveis, execute na raiz do repositório.

```bash
read -rp 'CNPJ com 14 dígitos: ' ATLAS_CNPJ
export ATLAS_CNPJ
if [ ! -f secrets/postgres-password ]; then
  (umask 077; openssl rand -hex 32 > secrets/postgres-password)
fi
# O diretório pai protege a senha no host. O serviço roda com usuário próprio.
chmod 700 secrets
chmod 444 secrets/postgres-password
docker compose up -d --build
read -rp 'E-mail de acesso: ' Bootstrap__Email
read -rsp 'Senha de acesso: ' Bootstrap__Password
printf '\n'
export Bootstrap__Email Bootstrap__Password
docker compose run --rm -e Bootstrap__Email -e Bootstrap__Password api --bootstrap-admin
unset Bootstrap__Email Bootstrap__Password
```

Para importar no CachyOS, instale o SDK .NET 10 indicado em `global.json` e execute:

```bash
read -rsp 'Senha do SQLCipher (Enter para SQLite): ' Atlas__LegacyPassword
printf '\n'
Atlas__Cnpj="$ATLAS_CNPJ" Atlas__LegacyPassword="$Atlas__LegacyPassword" \
ConnectionStrings__Database="Host=127.0.0.1;Port=${ATLAS_DB_PORT:-55432};Database=atlas;Username=atlas;Password=$(cat secrets/postgres-password)" \
  dotnet run --project backend/Atlas.Api -- --importar-historico /caminho/nfe_manifestacoes_seguro.db
unset Atlas__LegacyPassword
```

## Reprocessar respostas SEFAZ em ambiente de teste

A implementação em C# monta SOAP para `distNSU` e `consNSU`, lê os retornos compactados e valida os NSUs. O replay usa o arquivo bruto de uma consulta já realizada e as tabelas `sefaz_*` do PostgreSQL. Use um banco separado para validar a sequência histórica. Rode a migração antes do replay e configure `Atlas__Cnpj` e `ConnectionStrings__Database`.

```bash
dotnet run --project backend/Atlas.Api -- --migrate
dotnet run --project backend/Atlas.Api -- --reprocessar-sefaz distNSU 000000000000041 /caminho/resposta.xml
```

Informe o NSU enviado na requisição original. Para `consNSU`, carregue primeiro uma resposta `distNSU` que estabeleça o cursor. O replay guarda o XML bruto antes de validar, grava os documentos e o cursor juntos e ignora a reaplicação da mesma resposta. O processamento de `consNSU` e a rejeição 656 preservam o cursor. O replay preserva os documentos para verificação. Para consultar a SEFAZ com certificado e publicar na Consulta, use os comandos de sincronização manual.

Uma resposta inválida fica arquivada com o motivo em **Status SEFAZ**. O Atlas preserva o último NSU confirmado e exclui essa resposta do reprocessamento automático. Na próxima execução elegível, a coleta retoma a partir do NSU salvo.

O teste de protocolo roda com `dotnet run --project tests/Atlas.Sefaz.Checks`. Para executar também a integração, configure `ATLAS_TEST_DATABASE` apontando para um PostgreSQL de teste vazio cujo nome comece por `atlas_test_` e aplique as migrações nele antes de executar.

## Sincronização manual em C#

O comando processa um lote por execução. Ele retoma primeiro uma resposta pendente, respeita a janela configurada em horário de Brasília e consulta o PostgreSQL para verificar a pausa e o limite de recuperação. Novas NF-e, manifestações, CC-e e cancelamentos reconhecidos aparecem na Consulta. Os documentos completos ficam gravados no PostgreSQL.

Para a primeira execução, pare a coleta Python do CNPJ e importe a cópia final do banco. Se o banco legado não tiver estado gravado, informe o cursor em `Sefaz__InitialNsu`. Depois, use o cursor persistido removendo essa variável. Selecione a UF em **Administração → Controles SEFAZ → Agenda automática** ou configure `Sefaz__Uf` com o código da UF, como `33` para o RJ. O padrão da janela é 22:00 a 04:00. Ajuste com `Sefaz__WindowStart` e `Sefaz__WindowEnd`.

Para A1, informe `Sefaz__CertificatePath` e `Sefaz__CertificatePasswordFile`, com o caminho de um arquivo privado contendo a senha. No Windows, também é possível informar `Sefaz__CertificateThumbprint` de um certificado no repositório Pessoal do usuário que executa o comando. Valide o acesso à chave privada e o dispositivo no ambiente da TI.

```bash
dotnet run --project backend/Atlas.Api -- --migrate
dotnet run --project backend/Atlas.Api -- --sincronizar-sefaz
dotnet run --project backend/Atlas.Api -- --recuperar-nsu 000000000000042
```

A recuperação manual aceita um NSU por comando e preserva o cursor de distribuição. A fila prioritária e o agendamento são configurados na próxima seção. A atualização da cópia histórica deve ocorrer antes da primeira tentativa de sincronização C#.

## Fila prioritária e agenda em C#

Depois de aplicar a migração e estabelecer o cursor pelo comando manual, use os comandos abaixo com o mesmo CNPJ e PostgreSQL:

```bash
dotnet run --project backend/Atlas.Api -- --enfileirar-nsu 000000000000042 alta
dotnet run --project backend/Atlas.Api -- --fila-nsu
dotnet run --project backend/Atlas.Api -- --cancelar-nsu 000000000000042
```

A fila aceita prioridade `alta` ou `normal`, com limite de 100 pendências. Cada horário agendado processa um NSU pendente elegível, começando pela maior prioridade. Quando a fila não tem item elegível, o agendador usa a distribuição. A aplicação grava a reserva de cada horário no PostgreSQL para evitar uma segunda chamada após reinício. Um item com retorno 137 fica indisponível, e um item recebido fica concluído mesmo se chegou pela distribuição.

Para ativar, inicie a API com `Sefaz__ScheduleEnabled=true`, as variáveis do certificado e da UF e o mesmo PostgreSQL. `Sefaz__ScheduleTimes` permite alterar a lista de horários, e `Sefaz__ScheduleDays` usa 0 para domingo até 6 para sábado. Por padrão a agenda fica desabilitada. Se usar Compose, configure essas variáveis e monte o certificado no serviço da API. Um certificado que depende do repositório do Windows exige execução no Windows.

Em **Status SEFAZ**, a sessão autenticada acompanha o cursor, a janela, a pausa registrada, a fila e as últimas 25 entradas de atividade. O próximo horário elegível é uma estimativa baseada na agenda, na pausa e na última reserva. A última gravação mostra a hora de processamento registrada a partir da migração de Status. O histórico anterior permanece visível pela hora de recebimento.

Em **Administração → Controles SEFAZ**, o administrador pode iniciar uma consulta com o cursor salvo, editar a agenda, cadastrar ou remover o certificado A1 e gerenciar alertas. A sincronização usa a mesma trava do agendador e do comando local e respeita a janela e a pausa. O próximo ciclo do agendador aplica os horários salvos na tela.

O Atlas protege o PFX e a senha com as chaves de Data Protection. Preserve `DataProtection__Path` ao trocar de servidor ou recriar o serviço e compartilhe o mesmo conjunto de chaves entre instâncias que usem o mesmo banco. O cadastro pela web tem precedência sobre o certificado da instalação. Ao remover o cadastro, o Atlas volta a usar a configuração da instalação. Use HTTPS para cadastrar o certificado pela rede.

A tela permite ativar alertas, editar destinatários, testar o envio e antecipar a próxima tentativa das entregas pendentes. Configure o host, a porta, o modo TLS, o remetente e as credenciais SMTP na instalação. O teste envia apenas para um destinatário da lista salva.

A fila pode ser preenchida pelos comandos ou pela importação descrita abaixo. A Consulta exibe também os vínculos CT-e reconhecidos nos lotes recebidos e mantém o cancelamento de uma chave de CT-e já identificada.

### Transferir o estado da sincronização

Antes de ativar o C#, pare a coleta legada e execute novamente `--importar-historico` com a cópia final do banco. A importação inclui o cursor, o máximo conhecido, as pausas, as respostas ainda pendentes, a fila e os intervalos de recuperação. O arquivo de origem permanece em modo leitura. Se já houver tentativas do C# ou respostas processadas no PostgreSQL do mesmo CNPJ, o comando recusa a substituição. Use um banco novo para ensaiar a migração.

A agenda tenta primeiro os NSUs de prioridade alta, depois os primeiros NSUs faltantes dos intervalos conhecidos e por fim a fila normal. Os documentos já registrados e as consultas concluídas ficam fora da recuperação. A rejeição 656 com `ultNSU` superior registra um intervalo e preserva o cursor confirmado. A recuperação mantém o cursor de distribuição.

### Conferir a migração

O comando `--importar-historico` abre o SQLite em leitura, executa `PRAGMA quick_check` e compara os dados normalizados com a cópia provisória no PostgreSQL. São conferidos os totais de notas, eventos, vínculos, itens e marcações, o conjunto de chaves da Consulta e da Emissão e os NSUs da origem quando disponíveis. A cópia só é publicada com a comparação aprovada. Se os valores divergem, a transação é revertida e a divergência fica registrada.

Em **Administração → Migração do banco → Integridade da migração**, o gráfico mostra o resultado da última comparação concluída, com data e valores por base. É um retrato da cópia ensaiada. Valide também relatórios e documentos representativos antes de virar a produção.

## Emissão, XML e Excel

Entre no Atlas e abra **Emissão**. A tela importa XMLs ou ZIPs de NF-e do CNPJ configurado e mostra notas e itens. Os filtros aceitam período, situação, número, chave, empresas e código, descrição ou NCM do item. O botão **Excel** gera a planilha de Emissão com os filtros aplicados, incluindo retenções de PIS e COFINS registradas no XML. A Consulta gera a planilha de Manifestação para o número ou a chave pesquisada.

As exportações de Consulta, TXT, Emissão e itens feitas na interface entram na **Central de Downloads**. A conta acompanha a geração por etapas, cancela pedidos ativos e pode baixar novamente os arquivos. O menu sinaliza arquivos prontos ou erros ainda não vistos. A fila e os arquivos ficam no PostgreSQL por CNPJ e conta. O serviço retoma pedidos interrompidos em caso de reinício e exclui os arquivos do histórico após sete dias ou quando excedem os 20 pedidos concluídos mais recentes da conta. Cada arquivo tem limite de 32 MiB.

O importador de histórico leva as notas e os itens de Emissão já salvos no SQLite/SQLCipher. O histórico de lotes em **Administração → Importações XML** detalha notas, cancelamentos, CC-e, duplicatas e erros. O CSV vai para a Central de Downloads. O upload em C# tem limite de 8 MiB por XML, 64 MiB de conteúdo expandido e 5.000 XMLs por lote. Se um arquivo for inválido, o lote é revertido. Um ZIP é lido em memória ou pelo fluxo temporário do upload, sem extrair entradas para diretórios da aplicação.

A nova versão tem telas para a fila de NSU e para registrar ou remover marcação local de cancelamento. O histórico registra usuário, motivo e data. A remoção de marcação local preserva cancelamentos reconhecidos pela SEFAZ.

Na tela **Aging**, envie o TXT delimitado, o XLSX de uma aba ou o PDF do Infor LN. Use **Ver prévia** para conferir as primeiras dez linhas dos lançamentos. Se houver erro, baixe o diagnóstico TXT. O Excel preserva a linha de origem e confere o saldo das faixas por título, por parceiro e no resultado cumulativo.

## Contas e auditoria

A conta criada por `--bootstrap-admin` recebe o perfil Administrador. Se a conta já foi criada em uma revisão anterior do Atlas C#, aplique as migrações e execute `dotnet run --project backend/Atlas.Api -- --promover-admin email@empresa.com` para o e-mail escolhido. Use o painel **Administração → Contas e auditoria** para cadastrar, editar, excluir, trocar senhas e bloquear ou liberar acessos. O perfil Consulta pode ler dados fiscais. Fiscal e Administrador também podem exportar. A migração atribui o perfil Fiscal às contas .NET já existentes sem perfil do Atlas para preservar o acesso delas. A exportação exige perfil Fiscal ou Administrador. Em **Perfil**, o usuário pode editar seus dados mediante confirmação da senha. Para habilitar solicitação de conta, configure `Atlas__SelfRegistration=true`. Cada conta solicitada começa bloqueada como Consulta e exige liberação administrativa. As contas antigas do Python precisam ser cadastradas novamente.

## Alertas por e-mail

Configure `Smtp__Enabled=true`, `Smtp__Host`, `Smtp__From` e `Smtp__Recipients` (e-mails separados por vírgula). Use `Smtp__Security=starttls` ou `ssl`, com portas padrão 587 e 465 respectivamente. Para autenticação, use `Smtp__User` e `Smtp__PasswordFile` apontando para um arquivo privado. Em Docker, monte o arquivo como segredo no serviço da API. A fila de alertas de Operação não Realizada fica no PostgreSQL. A API tenta novamente após 15 minutos em caso de erro. Configure os destinatários usando o ambiente da API.

Os alertas anteriores ao corte continuam no histórico legado. A transferência do banco fiscal não reenvia e-mails históricos. Após o SMTP aceitar uma mensagem, uma interrupção antes de confirmar a entrega no banco pode levar a uma nova tentativa.

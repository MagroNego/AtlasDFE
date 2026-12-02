# AtlasDFE 2.7.6 (candidata)

## Escopo fiscal

- Consulta, Emissão, exportações e situação manual usam os 14 dígitos do emitente nas posições 7 a 20 da chave de NF-e modelo 55. O CNPJ da distribuição continua identificando o titular do histórico NSU. Número, série, chave e período são aplicados antes de contar, paginar ou exportar. O Excel da Consulta mantém todas as CC-e que atendem aos filtros.
- A Consulta mostra data, protocolo e NSU da CC-e quando ela é o único tipo de evento encontrado para a nota. Quando uma manifestação também atende aos filtros, as cartas continuam disponíveis pela ação na linha. A mesma CC-e importada e distribuída é conciliada pelo protocolo.
- As novas execuções de distNSU e consNSU contam manifestações do destinatário e CC-e próprias em campos distintos. O histórico de execuções anteriores mantém os totais registrados na época.
- Novos avisos de Operação não Realizada (210240) exigem emissão própria. Avisos legados de fornecedores são excluídos da seleção para entrega. O diagnóstico da distribuição continua registrando os NSUs recebidos, inclusive de documentos fora do escopo.

## Compatibilidade e validação

A atualização preserva os documentos existentes, o banco SQLite ou SQLCipher e seu cursor NSU. Dois índices parciais são criados na próxima abertura para escrita. Consultas somente leitura já aplicam o filtro em bancos anteriores à criação desses índices. O ZIP usa a versão numérica 2.7.6, conforme a convenção do empacotador.

| Verificação local | Resultado |
| --- | --- |
| Suíte Python da `main` antes da correção | 518 testes passaram |
| Suíte Python da candidata | 527 testes passaram com Python 3.12 e `sqlcipher3==0.6.2` |
| Suíte JavaScript | 5 testes passaram |
| Empacotamento | ZIP oficial validado por integridade e SHA-256, com teste de importação a partir dos arquivos extraídos |

Os testes usaram dados sintéticos, SQLite e SQLCipher, com respostas SEFAZ e SMTP simulados. A homologação no Windows da empresa, com o banco e o certificado do ambiente, fica para a revisão.

## Atualização e rollback

1. Pare o Atlas e qualquer execução agendada. Registre a versão ou o commit instalado, o caminho do banco ativo e o último NSU. Faça backup com o app parado, incluindo o banco ativo, seus arquivos auxiliares caso existam, as configurações e os segredos. Use a mesma senha de banco no teste da candidata.
2. Teste a candidata em uma cópia do banco antes de instalar. Para voltar, pare novamente a aplicação e restaure o código da instalação anterior. A base Git usada nesta correção é `2f813adcf759bd0c7a1d86f1cacd1128335beb9d`. Para uma instalação por ZIP, use o pacote anterior conferido antes da atualização.
3. Reinicie com o banco atual e confira o último NSU antes de retomar a agenda. Mantenha a cópia anterior para recuperação de falhas no banco. Restaurá-la por uma reversão de código pode retroceder o cursor.
4. Se voltar à versão anterior, mantenha o SMTP desabilitado até revisar os alertas pendentes. A versão anterior pode voltar a selecionar eventos de fornecedores que a candidata deixou em fila sem entrega.

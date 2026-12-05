## Triagem da primeira execução

- **Gitleaks** registrou três ocorrências no histórico Python. A revisão encontrou dois nomes de armazenamento local de jobs do navegador e uma senha usada para gerar um banco temporário no teste de filtragem de itens. Esses três casos não foram confirmados como credenciais operacionais. A regra continua ativa e os alertas permanecem visíveis.
- **Semgrep** marcou três pontos de montagem de SQL da migração SQLite. A leitura dos chamadores mostrou nomes e fragmentos fixos e valores fornecidos como parâmetros. Não foi identificada entrada livre compondo SQL nesses três pontos. Os alertas de GitHub Actions com tag mutável são risco de cadeia de dependências. Este workflow fixa suas ações por SHA. Outros workflows ainda devem ser revisados.
- **ZAP passivo** sinalizou a CSP das páginas observadas. A falta de restrição específica para scripts é visível no código. Os alertas não demonstram XSS e o ZAP não avaliou todas as rotas nem uma sessão autenticada.
- **Trivy** não listou CVEs na primeira execução para os manifestos reconhecidos. A auditoria não cobriu as imagens finais nem o sistema operacional dos contêineres.

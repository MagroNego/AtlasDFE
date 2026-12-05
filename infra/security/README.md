# Auditoria defensiva do Atlas DFE

No GitHub, acesse **Actions → CI → Run workflow** e selecione `security/audit`. Se o aplicativo do celular não mostrar o botão, abra o GitHub no navegador em modo desktop. O ponto de entrada é o workflow `ci.yml`, que já oferece execução manual na branch padrão. Na branch de auditoria, esse workflow chama a auditoria em vez dos jobs normais. O workflow de auditoria também roda em push na branch e em PR dessa mesma branch para a branch C#.

No fim da execução, consulte o resumo do job **Relatório consolidado** ou baixe o artefato **atlas-relatorio-seguranca**. Os artefatos de evidência contêm apenas alertas filtrados e resultados dos controles. Os arquivos brutos são temporários e ficam fora dos artefatos.

| Etapa | Cobertura |
|---|---|
| Gitleaks | Histórico Git acessível na execução, incluindo os arquivos removidos que ainda constam nos commits pesquisados |
| Semgrep Community | Regras públicas de análise estática sem execução de código do projeto |
| Trivy | Dependências que a ferramenta reconhece nos arquivos de lock e manifestos |
| Testes da API | Sessão anônima, perfis Consulta/Fiscal/Administrador, cadastro bloqueado, acesso ao XML, autorização de alterações, CSRF e isolamento de exportações entre duas contas |
| OWASP ZAP | Observação passiva de respostas do frontend, em rotas fixas. Não inclui robô de descoberta, ataques, autenticação automática do ZAP ou teste de carga |

O ambiente de execução usa um PostgreSQL descartável, CNPJ e NF-e fictícios, certificado local de HTTPS criado para a execução e rede Docker interna sem portas no host. O certificado é só para o HTTPS de teste. A coleta está desativada. Os testes da API verificam o proxy HTTPS, enquanto o ZAP observa o frontend HTTP interno. Leve esse recorte em conta ao triar alertas de cabeçalho. O job de dependências atualiza regras e bases públicas antes ou durante a análise estática. Não acessa a SEFAZ nem uma implantação existente.

A análise pode indicar alertas que ainda precisam de triagem. Um relatório ausente, falha de ferramenta ou erro de uma verificação da API não equivale a uma auditoria aprovada. O CI falha se houver alerta de possível segredo sem triagem. As exceções são identificadas por revisão completa, caminho, linha e regra, e continuam no relatório. O repositório é público, então os artefatos devem continuar restritos a evidências sanitizadas. Credenciais reais devem ser revogadas e substituídas se forem encontradas.

## Strix Open Source

O Strix Open Source permite usar um modelo local, por exemplo via Ollama, o que pode evitar a compra de créditos do Strix Cloud e de chamadas a um provedor pago. O modelo e o executor ainda consomem tempo e capacidade de hardware. A viabilidade no executor gratuito do GitHub dependeria do tamanho do modelo, memória, tempo de execução e qualidade dos resultados. Não foi medido neste projeto. O Strix OSS não é uma dependência deste workflow.

Fontes: [execução manual no GitHub](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow), [ZAP Requestor](https://www.zaproxy.org/docs/desktop/addons/automation-framework/job-requestor/), [modelos para Strix](https://github.com/usestrix/strix/blob/main/docs/llm-providers/overview.mdx).

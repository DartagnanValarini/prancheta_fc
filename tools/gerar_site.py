#!/usr/bin/env python3
"""Gera as páginas de conteúdo do site (início, guias, sobre) com cabeçalho e rodapé iguais.
Uso: python3 tools/gerar_site.py   (rodar na raiz do repo; o texto de cada página fica em tools/site/*.html)
O jogo continua em catimba_fc.html; privacidade.html é mantida à mão."""
import os, re, sys

RAIZ = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FONTE = os.path.join(RAIZ, 'tools', 'site')

ADSENSE = ('<script async src="https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js'
           '?client=ca-pub-9315684481298702" crossorigin="anonymous"></script>')

NAV = [('index.html', 'Início'), ('guias/como-jogar.html', 'Como jogar'), ('guias/index.html', 'Guias'),
       ('sobre.html', 'Sobre')]

# (arquivo de saída, arquivo-fonte, título, descrição, item do menu ativo)
PAGINAS = [
    ('index.html', 'inicio.html', 'Catimba FC! — manager de futebol brasileiro grátis no navegador',
     'Jogo de técnico de futebol estilo Brasfoot que roda no navegador: quatro séries do Brasileiro, mais de 150 clubes, mercado, finanças e carreira longa. Grátis.', 'index.html'),
    ('guias/index.html', 'guias.html', 'Guias do Catimba FC! — táticas, finanças, elenco e acesso',
     'Todos os guias do Catimba FC!: como jogar, táticas e escalação, como sair da Série D, finanças do clube e gestão do elenco.', 'guias/index.html'),
    ('guias/como-jogar.html', 'como-jogar.html', 'Como jogar o Catimba FC! — guia para a primeira temporada',
     'Passo a passo da primeira temporada no Catimba FC!: escolher o clube, escalar, jogar a rodada, usar o mercado e cumprir as metas da diretoria.', 'guias/como-jogar.html'),
    ('guias/taticas.html', 'taticas.html', 'Táticas no Catimba FC! — esquemas, estilo e marcação',
     'Guia de táticas do Catimba FC!: quando usar 4-4-2, 4-3-3, 3-5-2 e 5-3-2, estilo ofensivo ou defensivo, marcação, energia e jogador fora de posição.', 'guias/index.html'),
    ('guias/serie-d.html', 'serie-d.html', 'Como sair da Série D no Catimba FC! — guia de acesso',
     'Como funciona a Série D no Catimba FC! (16 grupos, mata-mata e seis vagas de acesso) e o que fazer para subir na primeira temporada.', 'guias/index.html'),
    ('guias/financas.html', 'financas.html', 'Finanças no Catimba FC! — caixa, salários, mercado e empréstimo',
     'Como manter o caixa do clube no azul no Catimba FC!: receitas, folha salarial, compra e venda de jogadores, leilões, prêmios e empréstimo bancário.', 'guias/index.html'),
    ('guias/elenco.html', 'elenco.html', 'Gestão de elenco no Catimba FC! — moral, forma, potencial e base',
     'Como cuidar do elenco no Catimba FC!: moral, forma, energia, potencial dos jovens, renovação de contratos, aposentadoria e categoria de base.', 'guias/index.html'),
    ('sobre.html', 'sobre.html', 'Sobre o Catimba FC!',
     'Quem faz o Catimba FC!, por que o jogo existe, como ele é mantido e como falar com a gente.', 'sobre.html'),
]


def rel(de, para):
    """caminho relativo de uma página para outra (ambas relativas à raiz)."""
    return os.path.relpath(para, os.path.dirname(de) or '.').replace(os.sep, '/')


def pagina(saida, fonte, titulo, desc, ativo):
    corpo = open(os.path.join(FONTE, fonte), encoding='utf-8').read()
    # links internos escritos como "/caminho" no texto-fonte viram relativos à página
    corpo = re.sub(r'href="/([^"]*)"', lambda m: 'href="%s"' % rel(saida, m.group(1) or 'index.html'), corpo)
    nav = ''.join('<a href="%s"%s>%s</a>' % (rel(saida, h), ' aria-current="page"' if h == ativo else '', t)
                  for h, t in NAV)
    r = lambda p: rel(saida, p)
    return f'''<!DOCTYPE html>
<html lang="pt-BR">
<head>
<meta charset="UTF-8">
<meta name="viewport" content="width=device-width, initial-scale=1.0">
{ADSENSE}
<title>{titulo}</title>
<meta name="description" content="{desc}">
<meta name="theme-color" content="#111112">
<link rel="canonical" href="https://catimbafc.com.br/{saida[:-len('index.html')] if saida.endswith('index.html') else saida}">
<meta property="og:title" content="{titulo}">
<meta property="og:description" content="{desc}">
<meta property="og:type" content="website">
<meta property="og:locale" content="pt_BR">
<link rel="icon" href="{r('icons/icon-192.png')}">
<link rel="manifest" href="{r('manifest.webmanifest')}">
<link rel="preconnect" href="https://fonts.googleapis.com">
<link href="https://fonts.googleapis.com/css2?family=Bungee&family=Space+Mono:wght@400;700&display=swap" rel="stylesheet">
<link rel="stylesheet" href="{r('site.css')}">
</head>
<body>
<header class="top"><div class="top-in">
  <a class="logo" href="{r('index.html')}">CATIMBA<b>.</b>FC<b>!</b></a>
  <nav class="nav">{nav}</nav>
  <a class="btn-jogar" href="{r('catimba_fc.html')}">▶ Jogar</a>
</div></header>
<main>
{corpo.strip()}
</main>
<footer class="rodape"><div class="rodape-in">
  <div>© 2026 Catimba FC! · Clubes e jogadores fictícios; nomes parecidos com os de clubes reais são paródia.</div>
  <div class="links"><a href="{r('sobre.html')}">Sobre e contato</a><a href="{r('guias/index.html')}">Guias</a><a href="{r('privacidade.html')}">Política de privacidade</a><a href="https://instagram.com/catimbafcbr" rel="noopener">@catimbafcbr</a></div>
</div></footer>
</body>
</html>
'''


def main():
    for saida, fonte, titulo, desc, ativo in PAGINAS:
        destino = os.path.join(RAIZ, saida)
        os.makedirs(os.path.dirname(destino), exist_ok=True)
        html = pagina(saida, fonte, titulo, desc, ativo)
        if '--check' in sys.argv:
            if open(destino, encoding='utf-8').read() != html:
                print('desatualizada:', saida); sys.exit(1)
        else:
            open(destino, 'w', encoding='utf-8').write(html)
    print('site: %d páginas %s.' % (len(PAGINAS), 'conferidas' if '--check' in sys.argv else 'geradas'))


if __name__ == '__main__':
    main()

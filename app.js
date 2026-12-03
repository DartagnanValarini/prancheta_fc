/* ====================================================================
   Catimba FC! — lógica do jogo
   ==================================================================== */

/* ---------- DATA PROVIDERS (abstração) ---------- */
class MockProvider{
  constructor(d){ this.data=d; this.label='MOCK'; }
  async getTeams(){ return JSON.parse(JSON.stringify(this.data.teams)); }
}
// ordem fixa dos atributos (colunas do banco). O save v12 usa o ÍNDICE nesta lista.
const ATTR_ORDEM=["corners","crossing","dribbling","finishing","first_touch","freekick",
      "heading","long_shots","long_throws","marking","passing","penalty","tackling","technique",
      "agression","antecipation","bravery","composure","concentration","decisions","determination",
      "flair","leadership","off_the_ball","positioning","teamwork","vision","work_rate",
      "acceleration","agility","balance","jump_reach","natural_fitness","pace","stamina","strength",
      "aerial_reach","command_of_area","communication","handling","kicking","one_on_ones",
      "reflexes","rushing_out","throwing"];

class SupabaseProvider{
  constructor(url,key){
    if(!window.supabase) throw new Error('supabase-js não carregou');
    this.client=window.supabase.createClient(url,key); this.label='SUPABASE';
    this.fonte=null;   // 'estatico' | 'banco' — de onde vieram os jogadores da última carga
  }
  get ARQ_DADOS(){ return 'dados/br.json'; }
  // Dados dos jogadores: primeiro o ARQUIVO ESTÁTICO (dados/br.json, servido pelo
  // GitHub Pages com gzip + cache do navegador → não gasta o tráfego do Supabase,
  // roadmap §6.4 item 28). Qualquer falha (arquivo ausente, formato velho, offline)
  // cai na consulta ao banco, que continua sendo a fonte da verdade.
  async getTeams(divisoes){
    try{
      const est=await this.lerEstatico(divisoes);
      if(est){ this.fonte='estatico'; return est; }
    }catch(e){ /* cai no banco */ }
    this.fonte='banco';
    return this.lerBanco(divisoes);
  }
  // arquivo gerado por tools/exportar_dados.mjs: {v:1, teams:[{…}], cols:[…], rows:[[…]]}
  async lerEstatico(divisoes){
    if(typeof fetch!=='function' || typeof location==='undefined' || !/^https?:/.test(location.protocol)) return null;
    const r=await fetch(this.ARQ_DADOS, {cache:'no-cache'});   // no-cache = revalida (304 se não mudou)
    if(!r.ok) return null;
    const d=await r.json();
    if(!d || d.v!==1 || !Array.isArray(d.teams) || !Array.isArray(d.cols) || !Array.isArray(d.rows)) return null;
    let teams=d.teams;
    if(divisoes && divisoes.length) teams=teams.filter(t=>divisoes.includes(t.divisao));
    if(!teams.length) return null;
    const ids=new Set(teams.map(t=>t.id)), cols=d.cols;
    const players=[];
    for(const row of d.rows){
      const o={}; for(let i=0;i<cols.length;i++) o[cols[i]]=row[i];
      if(ids.has(o.team_id)) players.push(o);
    }
    if(!players.length) return null;
    players.sort((a,b)=>a.id-b.id);   // mesma ordem da consulta ao banco
    return this.montar(teams, players);
  }
  async lerBanco(divisoes){
    // times (tabela 'team', singular)
    let q=this.client.from('team').select('id,nome,abrev,cidade,divisao,saldo,escudo,cor1,cor2');
    if(divisoes && divisoes.length) q=q.in('divisao',divisoes);
    const {data:teams,error:e1}=await q;
    if(e1) throw new Error('team: '+e1.message);
    if(!teams||!teams.length) throw new Error('tabela team vazia');
    const ids=teams.map(t=>t.id);
    // jogadores: o Supabase limita a 1000 linhas por request → PAGINA em blocos
    const players=[];
    const PAG=1000;
    for(let de=0; ; de+=PAG){
      const {data,error}=await this.client.from('player').select('*')
        .in('team_id',ids).order('id',{ascending:true}).range(de, de+PAG-1);
      if(error) throw new Error('player: '+error.message);
      players.push(...(data||[]));
      if(!data || data.length<PAG) break;
    }
    return this.montar(teams, players);
  }
  // linhas cruas (formato das tabelas team/player) → times do jogo
  montar(teams, players){
    // colunas de atributo (0-100) que alimentam o cálculo de overall
    const ATTR_COLS=ATTR_ORDEM;

    const byT={}; (players||[]).forEach(p=>(byT[p.team_id]||=[]).push(p));
    const SETOR_SIGLA={goleiro:'GK',defesa:'DEF',meio:'MEI',ataque:'ATQ'};
    return teams.map(t=>({
      id:t.id, abrev:t.abrev, nome:t.nome, cidade:t.cidade, divisao:t.divisao||'A', saldo:t.saldo,
      escudo:t.escudo, cor1:t.cor1||'#333', cor2:t.cor2||'#fff',
      players:(byT[t.id]||[]).map((p,idx)=>{
        const attrs={}; ATTR_COLS.forEach(c=>attrs[c]=p[c]??0);
        return {
          nome:p.player_name, numero:p.numero??(idx+1),
          pid:p.id,                                // id estável do banco (sobrevive a transferências)
          setorNat:SETOR_SIGLA[p.setor]||'MEI',   // dica: GK/DEF/MEI/ATQ
          energia:p.energia??100,
          idade:p.age, valor:p.valor, salario:p.salario, contratoMeses:p.contract,
          pais:'BR',
          jogos:p.games||0, gols:p.gols||0, expulsoes:p['expulsões']||0, lesoesTemporada:p.lesoes||0,
          altura:p.height, peso:p.weight, peDominante:p.preferred_foot, peFraco:p.weak_foot,
          foto:p.photo_player,
          attrs,
          _attrsBase:{...attrs},            // D3: atributos do banco (o save guarda só o que mudou)
          // --- Fase 2B: evolução/potencial ---
          potential:p.potential??null,      // overall-alvo na posição natural
          talento:p.talento??3,             // 1..5 velocidade de evolução
          aVenda:p.avenda??false,           // transferível
          moral:p.moral??65,                // A4: moral inicial neutra (65)
          _ovBase:null,                     // item 4: base de tendência (setado no 1º render/temporada)
          // 'forca' de exibição = melhor overall entre as posições
          forca: Math.max(...Object.keys(PESOS_POS).map(pos=>Motor.overallEm({attrs},pos))),
        };
      })
    }));
  }
  // NOTA: persistência foi removida do provider (era o save legado sem dono,
  // slot:'default'/user_id:null). O provider é agora SÓ fonte de dados.
  // Save/load oficial: App.salvarSupabase / App.carregarSlot em game_save
  // (por user_id + slot). Ver Fase 1 da rota.
}

/* ---------- ESQUEMAS TÁTICOS ---------- */
const ESQUEMAS={
  '4-4-2':{ZAG:2,LAT:2,MEI:4,ATA:2},
  '4-3-3':{ZAG:2,LAT:2,MEI:3,ATA:3},
  '3-5-2':{ZAG:3,LAT:0,MEI:5,ATA:2},
  '5-3-2':{ZAG:3,LAT:2,MEI:3,ATA:2},
};
const LINHAS={ // ordem de exibição no campo (de trás pra frente) — genérico (mock)
  '4-4-2':[['GOL'],['ZAG','ZAG','LAT','LAT'],['MEI','MEI','MEI','MEI'],['ATA','ATA']],
  '4-3-3':[['GOL'],['ZAG','ZAG','LAT','LAT'],['MEI','MEI','MEI'],['ATA','ATA','ATA']],
  '3-5-2':[['GOL'],['ZAG','ZAG','ZAG'],['MEI','MEI','MEI','MEI','MEI'],['ATA','ATA']],
  '5-3-2':[['GOL'],['ZAG','LAT','ZAG','LAT','ZAG'],['MEI','MEI','MEI'],['ATA','ATA']],
};
// LINHAS com POSIÇÕES FM reais (cada slot = uma posição FM concreta)
// ordem de exibição: da defesa (esquerda) ao ataque (direita) no campo horizontal
const LINHAS_FM={
  '4-4-2':[['GK'],['DL','DC','DC','DR'],['ML','MC','MC','MR'],['ST','ST']],
  '4-3-3':[['GK'],['DL','DC','DC','DR'],['MC','MC','MC'],['AML','ST','AMR']],
  '4-5-1':[['GK'],['DL','DC','DC','DR'],['ML','MC','MC','MC','MR'],['ST']],
  '4-2-3-1':[['GK'],['DL','DC','DC','DR'],['DM','DM'],['AML','AMC','AMR'],['ST']],
  '4-1-4-1':[['GK'],['DL','DC','DC','DR'],['DM'],['ML','MC','MC','MR'],['ST']],
  '3-5-2':[['GK'],['DC','DC','DC'],['WBL','MC','MC','MC','WBR'],['ST','ST']],
  '3-4-3':[['GK'],['DC','DC','DC'],['WBL','MC','MC','WBR'],['AML','ST','AMR']],
  '5-3-2':[['GK'],['WBL','DC','DC','DC','WBR'],['MC','MC','MC'],['ST','ST']],
  '5-4-1':[['GK'],['WBL','DC','DC','DC','WBR'],['ML','MC','MC','MR'],['ST']],
};

/* ---------- PESOS DE ATRIBUTOS POR POSIÇÃO (FM) ---------- */
// 3=chave, 2=importante, 1=útil. Nomes = colunas da tabela player (com as grafias do banco).
const PESOS_POS={
  GK:{3:["reflexes","handling","one_on_ones","positioning"],2:["aerial_reach","command_of_area","concentration","composure","agility"],1:["kicking","communication","decisions","bravery","jump_reach"]},
  DC:{3:["marking","tackling","positioning","heading"],2:["strength","jump_reach","bravery","antecipation","concentration"],1:["pace","composure","decisions","agression"]},
  DL:{3:["tackling","marking","pace","stamina"],2:["crossing","positioning","work_rate","acceleration","agility"],1:["dribbling","passing","teamwork","antecipation"]},
  DR:{3:["tackling","marking","pace","stamina"],2:["crossing","positioning","work_rate","acceleration","agility"],1:["dribbling","passing","teamwork","antecipation"]},
  WBL:{3:["pace","stamina","crossing","tackling"],2:["acceleration","work_rate","dribbling","marking","agility","teamwork"],1:["positioning","passing","technique","balance"]},
  WBR:{3:["pace","stamina","crossing","tackling"],2:["acceleration","work_rate","dribbling","marking","agility","teamwork"],1:["positioning","passing","technique","balance"]},
  DM:{3:["tackling","positioning","antecipation","teamwork"],2:["marking","composure","stamina","strength","decisions","work_rate"],1:["passing","vision","concentration","first_touch"]},
  MC:{3:["passing","work_rate","stamina","decisions"],2:["technique","vision","first_touch","teamwork","positioning","tackling"],1:["dribbling","composure","long_shots","antecipation"]},
  ML:{3:["pace","crossing","stamina","dribbling"],2:["acceleration","work_rate","agility","technique","first_touch"],1:["passing","flair","balance","teamwork"]},
  MR:{3:["pace","crossing","stamina","dribbling"],2:["acceleration","work_rate","agility","technique","first_touch"],1:["passing","flair","balance","teamwork"]},
  AMC:{3:["vision","passing","technique","off_the_ball"],2:["flair","first_touch","dribbling","decisions","composure"],1:["finishing","long_shots","agility","antecipation"]},
  AML:{3:["pace","acceleration","dribbling","agility"],2:["crossing","finishing","flair","technique","off_the_ball"],1:["first_touch","passing","balance","work_rate"]},
  AMR:{3:["pace","acceleration","dribbling","agility"],2:["crossing","finishing","flair","technique","off_the_ball"],1:["first_touch","passing","balance","work_rate"]},
  ST:{3:["finishing","off_the_ball","composure","antecipation"],2:["heading","strength","first_touch","technique","acceleration"],1:["pace","dribbling","jump_reach","long_shots","balance"]},
};
// xG (fração ofensiva) por posição; xGA = 1 - xG
const XG_POS={GK:0,DC:.05,DL:.25,DR:.25,WBL:.30,WBR:.30,DM:.30,MC:.50,ML:.55,MR:.55,AMC:.75,AML:.80,AMR:.80,ST:.95};
// mapeamento posição FM -> slot genérico do jogo (5 posições dos esquemas atuais)
const POS_TO_SLOT={GK:"GOL",DC:"ZAG",DL:"LAT",DR:"LAT",WBL:"LAT",WBR:"LAT",
  DM:"MEI",MC:"MEI",ML:"MEI",MR:"MEI",AMC:"MEI",AML:"ATA",AMR:"ATA",ST:"ATA"};
// slot genérico -> posição FM padrão (pra calcular overall quando só temos o slot)
const SLOT_TO_POS={GOL:"GK",ZAG:"DC",LAT:"DL",MEI:"MC",ATA:"ST"};

// nome amigável das 14 posições FM
const POS_NOME={GK:'Goleiro',DC:'Zagueiro',DL:'Lateral E',DR:'Lateral D',
  WBL:'Ala E',WBR:'Ala D',DM:'Volante',MC:'Meio-campo',ML:'Meia E',MR:'Meia D',
  AMC:'Meia Ofensivo',AML:'Ponta E',AMR:'Ponta D',ST:'Atacante'};

// setor natural (sigla curta) por posição
const POS_SETOR={GK:'GK',DC:'DEF',DL:'DEF',DR:'DEF',WBL:'DEF',WBR:'DEF',
  DM:'MEI',MC:'MEI',ML:'MEI',MR:'MEI',AMC:'MEI',AML:'ATQ',AMR:'ATQ',ST:'ATQ'};

// ROLES do FM disponíveis por posição (Etapa 1: rótulo; Etapa 2: pesos próprios)
/* ---------- ROLES: modificadores sobre os pesos da posição ----------
   Cada role define:
     mods: {atributo: delta_de_peso}  -> soma ao peso que o atributo já tem na posição
                                          (peso mínimo resultante é 0)
     pe: 'interno' | 'externo' | undefined
        - 'interno' (corta pra dentro): pede pé OPOSTO ao lado (canhoto na direita, destro na esquerda)
        - 'externo' (vai à linha):     pede pé DO lado (destro na direita, canhoto na esquerda)
        - undefined: pé não importa
   O lado vem da posição (…R = direita, …L = esquerda).
*/
const ROLES_DEF={
  GK:{
    'Goleiro':{mods:{}},
    'Goleiro-Líbero':{mods:{rushing_out:3, kicking:2, passing:2, pace:1, composure:1}},
  },
  DC:{
    'Zagueiro':{mods:{}},
    'Zagueiro de Saída':{mods:{passing:3, first_touch:2, composure:2, technique:2, vision:1}},
    'Zagueiro Cabeça-de-Área':{mods:{heading:3, strength:2, bravery:2, marking:1}},
    'Líbero':{mods:{passing:2, dribbling:2, pace:2, composure:1, off_the_ball:1}},
  },
  DL:{
    'Lateral':{mods:{}},
    'Lateral de Apoio':{mods:{crossing:2, stamina:2, work_rate:2, dribbling:1}},
    'Lateral Invertido':{mods:{passing:3, positioning:2, tackling:1, composure:1}, pe:'interno'},
  },
  DR:{
    'Lateral':{mods:{}},
    'Lateral de Apoio':{mods:{crossing:2, stamina:2, work_rate:2, dribbling:1}},
    'Lateral Invertido':{mods:{passing:3, positioning:2, tackling:1, composure:1}, pe:'interno'},
  },
  WBL:{
    'Ala':{mods:{}},
    'Ala Completo':{mods:{crossing:2, dribbling:2, stamina:2, off_the_ball:1, finishing:1}},
    'Ala Invertido':{mods:{passing:2, long_shots:2, positioning:1}, pe:'interno'},
  },
  WBR:{
    'Ala':{mods:{}},
    'Ala Completo':{mods:{crossing:2, dribbling:2, stamina:2, off_the_ball:1, finishing:1}},
    'Ala Invertido':{mods:{passing:2, long_shots:2, positioning:1}, pe:'interno'},
  },
  DM:{
    'Volante':{mods:{}},
    'Primeiro Volante':{mods:{tackling:3, marking:2, agression:2, strength:1}},
    'Cabeça-de-Área':{mods:{tackling:2, positioning:2, strength:2, heading:1, bravery:1}},
    'Maestro Recuado':{mods:{passing:3, vision:3, composure:2, technique:1}},
    'Regista':{mods:{passing:3, vision:3, flair:2, technique:2, decisions:1}},
  },
  MC:{
    'Meia Central':{mods:{}},
    'Box-to-Box':{mods:{stamina:3, work_rate:2, off_the_ball:2, long_shots:1, tackling:1}},
    'Maestro':{mods:{passing:3, vision:3, technique:2, composure:1}},
    'Mezzala':{mods:{dribbling:2, off_the_ball:2, long_shots:2, finishing:1, flair:1}},
    'Carrilero':{mods:{positioning:2, teamwork:2, tackling:2, stamina:1}},
  },
  ML:{
    'Meia':{mods:{}},
    'Meia Ofensivo':{mods:{crossing:2, dribbling:2, off_the_ball:2, finishing:1}},
    'Volante Recuado':{mods:{tackling:2, positioning:2, stamina:2, work_rate:1}},
  },
  MR:{
    'Meia':{mods:{}},
    'Meia Ofensivo':{mods:{crossing:2, dribbling:2, off_the_ball:2, finishing:1}},
    'Volante Recuado':{mods:{tackling:2, positioning:2, stamina:2, work_rate:1}},
  },
  AMC:{
    'Meia Atacante':{mods:{}},
    'Maestro Avançado':{mods:{passing:3, vision:3, technique:2, flair:1}},
    'Trequartista':{mods:{flair:3, technique:2, off_the_ball:2, dribbling:1, finishing:1}},
    'Armador':{mods:{passing:2, vision:2, decisions:2, composure:1}},
  },
  AML:{
    'Ponta':{mods:{crossing:2, pace:1}, pe:'externo'},
    'Ponta Invertido':{mods:{finishing:3, long_shots:2, dribbling:1}, pe:'interno'},
    'Extremo':{mods:{pace:3, acceleration:2, dribbling:2, crossing:1}},
    'Armador Avançado':{mods:{passing:2, vision:2, technique:2, flair:1}},
  },
  AMR:{
    'Ponta':{mods:{crossing:2, pace:1}, pe:'externo'},
    'Ponta Invertido':{mods:{finishing:3, long_shots:2, dribbling:1}, pe:'interno'},
    'Extremo':{mods:{pace:3, acceleration:2, dribbling:2, crossing:1}},
    'Armador Avançado':{mods:{passing:2, vision:2, technique:2, flair:1}},
  },
  ST:{
    'Centroavante':{mods:{}},
    'Finalizador':{mods:{finishing:3, composure:2, off_the_ball:2, antecipation:1}},
    'Falso 9':{mods:{passing:3, vision:2, technique:2, first_touch:2, dribbling:1}},
    'Homem-Alvo':{mods:{heading:3, strength:3, jump_reach:2, bravery:1}},
    'Atacante Completo':{mods:{finishing:2, dribbling:2, off_the_ball:1, technique:1, pace:1}},
    'Pressionador':{mods:{work_rate:3, stamina:2, agression:2, antecipation:1}},
  },
};
// lista de nomes de roles por posição (pros dropdowns) — derivada de ROLES_DEF
const ROLES_POS={};
for(const pos in ROLES_DEF) ROLES_POS[pos]=Object.keys(ROLES_DEF[pos]);


/* ---------- MOTOR ---------- */
const Motor={
  // monta o mapa de pesos {atributo: peso} da posição, já com os modificadores da role
  pesosCom(posFM, role){
    const w=PESOS_POS[posFM]; if(!w) return null;
    const mapa={};
    for(const grau in w){ const g=+grau; for(const a of w[grau]) mapa[a]=(mapa[a]||0)+g; }
    const rdef = role && ROLES_DEF[posFM] && ROLES_DEF[posFM][role];
    if(rdef && rdef.mods){
      for(const a in rdef.mods){ mapa[a]=Math.max(0,(mapa[a]||0)+rdef.mods[a]); }
    }
    return mapa;
  },

  // penalidade de pé (0 a 1, multiplica o overall). 1 = sem penalidade.
  // role.pe 'interno' pede pé oposto ao lado; 'externo' pede pé do lado.
  // pé fraco forte (weak_foot 1-5) suaviza a penalidade.
  fatorPe(p, posFM, role){
    const rdef = role && ROLES_DEF[posFM] && ROLES_DEF[posFM][role];
    if(!rdef || !rdef.pe) return 1;                 // pé não importa nessa role
    const lado = posFM.endsWith('R') ? 'D' : posFM.endsWith('L') ? 'E' : null;
    if(!lado) return 1;                              // posição central: sem lado
    const pe = (p.peDominante||'').toLowerCase().startsWith('e') ? 'E' : 'D';
    // pé "ideal" pra role
    const ideal = rdef.pe==='interno' ? (lado==='D'?'E':'D') : lado;
    if(pe===ideal) return 1;                         // pé certo: sem penalidade
    // pé errado: penalidade base −18%, suavizada pelo pé fraco (1★=cheia, 5★=quase nada)
    const wf = p.peFraco || 1;                       // 1..5
    const penalidadeMax = 0.18;
    const alivio = (wf-1)/4;                         // 0 (1★) .. 1 (5★)
    return 1 - penalidadeMax*(1-alivio);
  },

  // overall do jogador NUMA posição FM (opcionalmente com ROLE), a partir dos atributos
  overallEm(p, posFM, role){
    const mapa=this.pesosCom(posFM, role);
    const attrs=p.attrs; if(!mapa || !attrs) return p.forca||50;
    let soma=0, peso=0;
    for(const a in mapa){ soma+=(attrs[a]||0)*mapa[a]; peso+=100*mapa[a]; }
    if(peso===0) return p.forca||50;
    let ov = soma/peso*100;
    ov *= this.fatorPe(p, posFM, role);             // penalidade de pé (se aplicável)
    return Math.round(ov);
  },
  // overall no slot onde está escalado. Aceita posição FM (GK,DC,DL...) ou genérica (GOL,ZAG...)
  overallSlot(p, slot){
    if(!p.attrs) return p.forca||50; // mock: usa força fixa
    // se o slot já é uma posição FM conhecida, usa direto; senão mapeia do genérico
    const posFM = PESOS_POS[slot] ? slot : (SLOT_TO_POS[slot] || 'MC');
    return this.overallEm(p, posFM);
  },
  // fração xG da posição (FM ou genérica)
  xgSlot(slot){ const posFM=PESOS_POS[slot]?slot:(SLOT_TO_POS[slot]||'MC'); return XG_POS[posFM]??0.4; },

  // cor da adequação estilo FM: verde (bom) / amarelo (serve) / vermelho (fora)
  corAdequacao(ov){
    if(ov>=75) return 'var(--lemon)';      // verde/lemon = joga bem
    if(ov>=55) return '#e8c547';            // amarelo = serve
    return 'var(--loss)';                   // vermelho = fora de posição
  },

  // melhor overall do jogador numa posição, testando todas as roles daquela posição
  melhorOvNaPos(p, posFM){
    const roles=ROLES_POS[posFM]||[''];
    let best=-1, bestRole='';
    for(const r of roles){ const o=this.overallEm(p,posFM,r); if(o>best){best=o;bestRole=r;} }
    return {ov:best, role:bestRole, pos:posFM};
  },

  // melhor overall+role geral (entre todas as 14 posições)
  melhorGeral(p){
    let best={ov:-1,role:'',pos:'MC'};
    for(const pos of Object.keys(PESOS_POS)){
      const m=this.melhorOvNaPos(p,pos);
      if(m.ov>best.ov) best=m;
    }
    return best;
  },

  // melhor overall+role por SETOR (defesa/meio/ataque). Retorna {DEF,MEI,ATQ}
  melhorPorSetor(p){
    const grupos={DEF:['DC','DL','DR','WBL','WBR'], MEI:['DM','MC','ML','MR','AMC'], ATQ:['AML','AMR','ST']};
    const res={};
    for(const set in grupos){
      let best={ov:-1,role:'',pos:''};
      for(const pos of grupos[set]){ const m=this.melhorOvNaPos(p,pos); if(m.ov>best.ov) best=m; }
      res[set]=best;
    }
    return res; // {DEF:{ov,role,pos}, MEI:{...}, ATQ:{...}}
  },

  // rendimento = overall EFETIVO × energia. Se vier slot/role, usa o overall NAQUELE
  // slot (adequação real); sem slot, cai no melhor overall global (p.forca) — compat.
  rendimento(p, slotPos, role){
    const base = (p.attrs && slotPos)
      ? this.overallEm(p, PESOS_POS[slotPos]?slotPos:(SLOT_TO_POS[slotPos]||'MC'), role)
      : p.forca;
    // A4: moral tempera o rendimento (suave). Rating pode não existir em testes isolados.
    const fMoral = (typeof Rating!=='undefined' && Rating.fatorMoral) ? Rating.fatorMoral(p) : 1;
    return base*(p.energia/100)*fMoral;
  },
  disp(team){ return team.players.filter(p=>!p.lesionado && !(p.suspenso>0)); },

  escalarAuto(team,esquema){
    // COM atributos FM: aloca por melhor overall em cada slot FM do esquema
    if(team.players.some(p=>p.attrs) && LINHAS_FM[esquema]){
      const slots=LINHAS_FM[esquema].flat();
      const disp=this.disp(team);
      const usados=new Set(); const onze=new Array(slots.length).fill(null);
      // preenche posições mais especializadas primeiro (GK, defesa, ataque, meio)
      const ordemSlots=slots.map((pos,idx)=>({pos,idx}))
        .sort((a,b)=>{
          const prio={GK:0,DC:1,DL:1,DR:1,WBL:1,WBR:1,ST:2,DM:3,MC:3,ML:3,MR:3,AMC:4,AML:4,AMR:4};
          return (prio[a.pos]??5)-(prio[b.pos]??5);
        });
      for(const {pos,idx} of ordemSlots){
        let melhor=null, melhorOv=-1;
        for(const p of disp){
          if(usados.has(p.numero)) continue;
          const ov=Motor.overallEm(p,pos);
          if(ov>melhorOv){ melhorOv=ov; melhor=p; }
        }
        if(melhor){ onze[idx]=melhor; usados.add(melhor.numero); }
      }
      const resto=disp.filter(p=>!usados.has(p.numero)); let r=0;
      for(let k=0;k<onze.length;k++) if(!onze[k] && resto[r]){ onze[k]=resto[r++]; }
      return onze.filter(Boolean);
    }
    // SEM atributos (mock): sistema antigo por posição genérica
    const need={GOL:1,...ESQUEMAS[esquema]};
    const porPos={}; this.disp(team).forEach(p=>(porPos[p.posicao]||=[]).push(p));
    Object.values(porPos).forEach(a=>a.sort((x,y)=>this.rendimento(y)-this.rendimento(x)));
    const onze=[]; const usados=new Set();
    for(const [pos,n] of Object.entries(need)){
      const d=(porPos[pos]||[]).filter(p=>!usados.has(p));
      for(let i=0;i<n;i++) if(d[i]){ onze.push(d[i]); usados.add(d[i]); }
    }
    const faltam=11-onze.length;
    if(faltam>0){
      const resto=this.disp(team).filter(p=>!usados.has(p))
        .sort((a,b)=>this.rendimento(b)-this.rendimento(a));
      for(let i=0;i<faltam;i++) if(resto[i]){ onze.push(resto[i]); usados.add(resto[i]); }
    }
    return onze;
  },

  // checa se um jogador está na posição natural pra dada slot-posição
  natural(player,slotPos){ return player.posicao===slotPos; },

  // força atual de um jogador no slot onde está (× energia/100), considerando a ROLE
  forcaAtual(p, slotPos, role){
    let base;
    if(p.attrs && slotPos){
      const posFM = PESOS_POS[slotPos] ? slotPos : (SLOT_TO_POS[slotPos] || 'MC');
      base = this.overallEm(p, posFM, role);       // overall na posição+role = adequação
    } else {
      base = p.forca;
      if(slotPos && p.posicao!==slotPos) base*=0.75;
    }
    // A4: moral tempera a força efetiva na partida (mesmo fator suave do rendimento)
    const fMoral = (typeof Rating!=='undefined' && Rating.fatorMoral) ? Rating.fatorMoral(p) : 1;
    return base * (p.energia/100) * fMoral;
  },

  // adequação (%) do jogador a um slot — pra exibir no campo (verde/amarelo/vermelho)
  adequacao(p, slotPos, role){
    if(!p.attrs) return p.posicao===slotPos?100:60;
    const posFM = PESOS_POS[slotPos] ? slotPos : (SLOT_TO_POS[slotPos] || 'MC');
    return this.overallEm(p, posFM, role);
  },

  // força do time somando cada jogador em campo pela SUA posição e role
  forcaCampo(campo){
    if(!campo.length) return 30;
    return campo.reduce((s,c)=>{
      const p=c.ref||c;
      const en=c.energia!=null?c.energia:p.energia;
      let base;
      if(p.attrs && c.posicao){
        const posFM = PESOS_POS[c.posicao] ? c.posicao : (SLOT_TO_POS[c.posicao]||'MC');
        base = this.overallEm(p, posFM, c.role);
      } else base = c.forca||p.forca;
      return s + base*(en/100);
    },0);
  },

  // FORÇA DO TIME = SOMA da força atual dos que estão em campo (roles: array paralelo opcional)
  forcaEmCampo(onze, slots, roles){
    if(!onze.length) return 30;
    return onze.reduce((s,p,i)=>s+this.forcaAtual(p, slots?slots[i]:null, roles?roles[i]:null), 0);
  },

  // compat: força média pra exibição
  forcaOnze(onze, slots, roles){
    if(!onze.length) return 30;
    return this.forcaEmCampo(onze,slots,roles)/onze.length;
  },

  // chance de gol de um lado num minuto, dadas as forças EM CAMPO (soma) e estilos
  // mando: true = quem ataca é o mandante; false = quem DEFENDE é o mandante.
  // bonusMando (opcional): o mando desse jogo (padrão MANDO_PCT; a torcida mexe no do usuário)
  chanceGol(fAtk, fDef, estiloAtk, estiloDef, mando, bonusMando){
    const est={ofensivo:1.35,normal:1.0,defensivo:0.72};
    const M=(bonusMando!=null)?bonusMando:this.MANDO_PCT;
    // Fase 0: mando percentual (+7%) em vez de +40 absoluto — escala igual entre séries.
    // Balanceamento (05/10/2026): a força entra elevada a EXP_FORCA — antes era linear
    // e um time 16% mais fraco ainda ficava com 46% das chances (o mais fraco da Série A
    // brigava por G-4). Mando e estilo continuam multiplicando por fora (mesmo peso de antes);
    // como as duas fatias somam ~1, o total de gols por jogo quase não muda.
    // Mando (06/10/2026): vale no ATAQUE e na DEFESA do mandante. Antes era +7% só no ataque e
    // jogar em casa quase não importava (mandante 37% × visitante 35%). Com +30% nos dois:
    // ~44% × 27% × 29% (Brasileirão ≈ 47% × 27% × 26%); gols por jogo seguem ~2,4.
    const atk=Math.pow(fAtk,this.EXP_FORCA)*(mando?(1+M):1)*est[estiloAtk];
    const def=Math.pow(fDef,this.EXP_FORCA)*(mando?1:(1+M))*(estiloDef==='defensivo'?1.3:estiloDef==='ofensivo'?0.82:1);
    // Fase 0: *0.027 estabiliza ~2,5 gols/jogo (harness_calibracao.js: 2,71 -> 2,44).
    return (atk/(def+atk))*0.027;
  },
  MANDO_PCT:0.30,   // mando: +30% no ataque e na defesa do mandante (06/10/2026; era +7% só no ataque)
  MANDO_TORCIDA:0.10,   // torcida do USUÁRIO mexe no mando dele: eufórica (100) +10 p.p., revoltada (20) −10 p.p.
  EXP_FORCA:3,      // quanto a diferença de força pesa no placar (1 = linear, como era até 05/10/2026)

  // desgaste fixo por minuto jogado (Fase 0: ~−7 na partida cheia, saldo do ciclo não-negativo)
  desgastarMinuto(onze){
    onze.forEach(p=>{ p.energia=Math.max(0, p.energia-0.078); });
  },

  // risco de lesão ao FIM do jogo, baseado na energia final
  checarLesao(onze){
    const les=[];
    onze.forEach(p=>{
      const risco=p.energia<30?0.06:p.energia<60?0.025:0.008;
      if(Math.random()<risco){ p.lesionado=Math.floor(Math.random()*18)+4; les.push({nome:p.nome,dias:p.lesionado}); }
    });
    return les;
  }
};

/* ====================================================================
   EVOLUÇÃO (Fase 2B) — passiva por idade + tempero de forma
   Mexe nos 45 atributos individuais. Overall sobe como consequência.
   ==================================================================== */
const Evolucao={
  PASSO_BASE: 2.4,          // magnitude do ganho por rodada (calibrável)

  // fator idade: >0 evolui, ~0 estável, <0 declina. Espelha o Brasfoot.
  fatorIdade(age){
    if(age<=19) return 1.35;
    if(age<=21) return 1.15;
    if(age<=23) return 0.95;
    if(age<=26) return 0.60;
    if(age<=29) return 0.30;
    if(age<=31) return 0.12;
    if(age<=32) return -0.08;      // começa a cair de leve
    if(age<=34) return -0.14;      // declínio suave
    if(age<=36) return -0.24;
    return -0.38;                  // 37+ cai rápido
  },

  // talento 1..5 -> multiplicador de velocidade
  fatorTalento(t){ return ({1:0.55,2:0.8,3:1.0,4:1.25,5:1.6})[t||3]||1.0; },

  // tempero de forma: jogou? venceu? Quem não joga evolui menos.
  fatorForma(jogou, venceu){
    let f = jogou ? 1.0 : 0.55;    // encostado ganha, mas menos
    if(jogou && venceu) f += 0.15; // vitória dá um empurrãozinho
    return f;
  },

  // growthFactor GLOBAL do jogador (potencial/ov natural). Fixo pra sempre.
  // Ancorado no overall inicial da MELHOR posição (natural).
  growthFactor(p){
    if(p._growth!=null) return p._growth;
    const ovNat = (p._ovInicialNat!=null) ? p._ovInicialNat : Motor.melhorGeral(p).ov;
    const pot = p.potential || ovNat;
    p._growth = ovNat>0 ? Math.max(1, pot/ovNat) : 1;
    return p._growth;
  },

  // Tira a "foto" inicial: overall base por posição e o growthFactor.
  // Chamado UMA vez por jogador (âncora fixa). Idempotente.
  inicializar(p){
    if(p._ancora) return;
    const posNat = Motor.melhorGeral(p).pos;
    p._ovInicialNat = Motor.overallEm(p, posNat);
    p._posNat = posNat;
    this.growthFactor(p);                          // popula p._growth
    p.attrsDec = {};                               // acumulador decimal paralelo
    for(const a in p.attrs) p.attrsDec[a] = p.attrs[a];
    // Calibra o multiplicador de atributo (mult) pra que o overall da POSIÇÃO NATURAL
    // atinja exatamente o 'potential'. O overall é ponderado, então mult != growthFactor.
    // Busca binária sobre o multiplicador aplicado aos attrs-chave da posição.
    const pot = p.potential || p._ovInicialNat;
    p._capAttr = {};
    if(pot<=p._ovInicialNat){
      for(const a in p.attrs) p._capAttr[a]=p.attrs[a];   // sem folga
    } else {
      const teste=(mult)=>{
        const at={};
        for(const a in p.attrs) at[a]=Math.min(100, p.attrs[a]*mult);
        return Motor.overallEm({attrs:at, peDominante:p.peDominante, peFraco:p.peFraco}, posNat);
      };
      let lo=1, hi=2.5;
      for(let it=0; it<24; it++){ const mid=(lo+hi)/2; if(teste(mid)<pot) lo=mid; else hi=mid; }
      const mult=(lo+hi)/2;
      for(const a in p.attrs) p._capAttr[a]=Math.min(100, Math.round(p.attrs[a]*mult*10)/10);
    }
    p._ancora = true;
  },

  // aplica UMA rodada de evolução a um jogador, direcionada a posAlvo.
  // Retorna true se algum atributo inteiro mudou (pra saber se recalcula 'forca').
  // Fase 0: evolução por tipo de posição jogada.
  // natural (posição-alvo == posição natural)          -> 100%
  // treinada (mesmo setor da natural: DEF/MEI/ATQ)      -> 70%
  // improvisada (setor diferente)                        -> 30%
  fatorPosicaoTreino(p, posAlvo){
    const nat = p._posNat || (p._ancora ? p._posNat : Motor.melhorGeral(p).pos);
    if(!nat) return 1;
    if(posAlvo===nat) return 1.0;
    return (POS_SETOR[posAlvo] && POS_SETOR[posAlvo]===POS_SETOR[nat]) ? 0.7 : 0.3;
  },

  aplicarRodada(p, posAlvo, jogou, venceu){
    if(!p._ancora) this.inicializar(p);
    const fIdade = this.fatorIdade(p.idade);
    if(fIdade===0) return false;                   // estagnação total
    const fTal = this.fatorTalento(p.talento);
    const fForma = this.fatorForma(jogou, venceu);
    const fPos = this.fatorPosicaoTreino(p, posAlvo);   // Fase 0: natural/treinada/improvisada
    const pesos = PESOS_POS[posAlvo] || PESOS_POS.MC;
    // monta lista {attr:pesoGrau} da posição (grau 3/2/1)
    const alvos = {};
    for(const grau in pesos){ for(const a of pesos[grau]) alvos[a]=Math.max(alvos[a]||0,+grau); }
    const somaPesos = Object.values(alvos).reduce((s,w)=>s+w,0) || 1;
    let mudou=false;
    const ganhoTot = this.PASSO_BASE * fIdade * fTal * fForma * fPos;
    for(const a in alvos){
      const cap = p._capAttr[a] ?? 100;
      if(fIdade>0 && p.attrsDec[a]>=cap) continue;  // chegou no teto daquele attr
      // distribui proporcional ao peso do atributo na posição
      let d = ganhoTot * (alvos[a]/somaPesos);
      // freio de gap: só desacelera nos últimos ~5 pts até o teto do attr
      if(fIdade>0){
        const gap = cap - p.attrsDec[a];
        d *= Math.max(0.2, Math.min(1, gap/5));
      }
      let nv = p.attrsDec[a] + d;
      if(fIdade>0) nv = Math.min(nv, cap);
      nv = Math.max(1, Math.min(100, nv));          // sanidade 1..100
      const antesInt = Math.floor(p.attrsDec[a]);
      p.attrsDec[a] = nv;
      const depoisInt = Math.floor(nv);
      if(depoisInt!==antesInt){ p.attrs[a]=depoisInt; mudou=true; }
    }
    return mudou;
  },

  // recalcula a 'forca' exibida (melhor overall) após mudanças de attrs
  recalcForca(p){
    p.forca = Math.max(...Object.keys(PESOS_POS).map(pos=>Motor.overallEm(p,pos)));
  },
};

/* ---------- RATING (Fase 0) ----------
   Camada única de "quão bom é o jogador". Todo sistema (ficha, mercado,
   substituição, expectativa, artilheiro) consulta AQUI em vez de recalcular,
   pra que presidente e motor concordem sobre "favorito" e ninguém compare
   overall global com overall de posição sem querer. Fina de propósito:
   delega ao Motor, só dá nomes claros ao que cada consulta significa. */
const Rating = {
  // melhor overall do jogador em QUALQUER posição (identidade global do jogador)
  overallGlobal(p){ return p.attrs ? Motor.melhorGeral(p).ov : (p.forca||50); },
  // overall do jogador NUM slot/role específico (adequação tática real)
  overallPosicao(p, slotPos, role){
    if(!p.attrs || !slotPos) return p.forca||50;
    const posFM = PESOS_POS[slotPos] ? slotPos : (SLOT_TO_POS[slotPos]||'MC');
    return Motor.overallEm(p, posFM, role);
  },
  // rendimento = overall × energia. Com slot → adequação real; sem → global.
  rendimento(p, slotPos, role){ return Motor.rendimento(p, slotPos, role); },

  /* ---------- MATCH RATING (A1) ----------
     Nota 0–10 de UMA partida para UM jogador. Base 6,0 (atuação neutra),
     ajustada pelo que o jogador FEZ e por como estava. Deriva de dados reais
     do motor (gols na rodada, cartões, energia final, adequação de posição),
     nunca de números inventados. É o insumo de: evolução por desempenho,
     jogador da rodada, valorização de mercado e o score do ranking.
     Parâmetros (tudo opcional exceto p):
       ctx = {
         slot, role,          // onde jogou (adequação real)
         golsFeitos,          // gols do jogador na partida (_golsRodada)
         assistencias,        // passes pra gol na partida (_assistRodada)
         golsSofridosTime,    // gols que o TIME dele levou (nota do GK/defesa)
         resultado,           // 'v' | 'e' | 'd' (do time do jogador)
         amarelos, expulso,   // disciplina na partida
         energiaFinal,        // 0–100 ao apito final
         minutos              // minutos em campo (default 90)
       }
  */
  matchRating(p, ctx){
    ctx = ctx || {};
    const min = (ctx.minutos!=null) ? ctx.minutos : 90;
    if(min<=0) return null;                 // não entrou em campo: sem nota
    let nota = 6.0;                          // atuação neutra

    // 1) adequação de posição: jogar fora da melhor posição derruba a base.
    //    compara o overall NO SLOT com o overall global do jogador.
    const ovSlot = this.overallPosicao(p, ctx.slot, ctx.role);
    const ovGlob = this.overallGlobal(p);
    if(ovGlob>0){
      const adeq = ovSlot/ovGlob;           // 1.0 = na posição; <1 = improvisado
      nota += (adeq-1)*3.0;                 // -0.3 por 10% fora de posição
    }

    const posFM = PESOS_POS[ctx.slot] ? ctx.slot : (SLOT_TO_POS[ctx.slot]||'MC');
    const ehGK = posFM==='GK';

    // 2) resultado do time (empurrãozinho coletivo)
    if(ctx.resultado==='v') nota += 0.6;
    else if(ctx.resultado==='d') nota -= 0.5;

    // 3) gols marcados — peso alto, decisivo pra artilheiro virar nota alta
    const gols = ctx.golsFeitos||0;
    if(gols>0) nota += gols*1.3;
    // 3b) assistências — menos que o gol, mas o garçom também sobe
    const ast = ctx.assistencias||0;
    if(ast>0) nota += ast*0.8;

    // 4) clean sheet / gols sofridos — pesa pro GK e zaga, leve pro resto
    const gsof = ctx.golsSofridosTime||0;
    if(ehGK || posFM==='DC' || posFM==='DL' || posFM==='DR' || posFM==='WBL' || posFM==='WBR'){
      const peso = ehGK ? 1.0 : 0.5;
      if(gsof===0) nota += 1.2*peso;        // não sofreu: bônus
      else nota -= Math.min(2.0, gsof*0.45)*peso; // sofreu: penalidade limitada
    }

    // 5) disciplina
    if(ctx.amarelos) nota -= 0.3*ctx.amarelos;
    if(ctx.expulso)  nota -= 1.5;

    // 6) energia final — quem terminou no talo rendeu; quem apagou, menos
    const en = (ctx.energiaFinal!=null) ? ctx.energiaFinal : (p.energia||100);
    if(en<40) nota -= 0.4;
    else if(en>80) nota += 0.15;

    // 7) minutos parciais aproximam a nota do neutro (jogou pouco = menos impacto)
    if(min<90){ const f=min/90; nota = 6.0 + (nota-6.0)*Math.max(0.4,f); }

    // trava 0–10, uma casa decimal
    nota = Math.max(0, Math.min(10, nota));
    return Math.round(nota*10)/10;
  },

  /* ---------- MORAL / FORMA / STATUS (A4) ----------
     Moral = 0–100 por jogador (p.moral), neutra em ~65. Reage às decisões do
     usuário (jogar × banco, resultado, nota do A1) e afeta rendimento e mercado.
     Status é DERIVADO (não persistido) da moral + contexto, calculado na hora. */
  MORAL_NEUTRA:65,
  moralDe(p){ return (p.moral!=null) ? p.moral : this.MORAL_NEUTRA; },

  // tendência de overall na temporada: compara overall atual com _ovBase (capturado
  // no início da temporada). Retorna 'up'|'down'|'flat'. Ignora ruído < 1 ponto.
  tendenciaOverall(p){
    const atual=this.overallGlobal(p);
    const base=(p._ovBase!=null)?p._ovBase:atual;
    if(atual>=base+1) return 'up';
    if(atual<=base-1) return 'down';
    return 'flat';
  },
  // seta HTML da tendência (▲ verde / ▼ vermelha / nada se estável)
  setaTendencia(p){
    const t=this.tendenciaOverall(p);
    if(t==='up')   return ' <span style="color:var(--lemon);font-size:.75em">▲</span>';
    if(t==='down') return ' <span style="color:var(--loss);font-size:.75em">▼</span>';
    return '';
  },

  // multiplicador de rendimento pela moral: 0→0.92, 65→1.0, 100→1.06 (suave)
  fatorMoral(p){
    const m=this.moralDe(p);
    if(m>=this.MORAL_NEUTRA) return 1 + (m-this.MORAL_NEUTRA)/(100-this.MORAL_NEUTRA)*0.06;
    return 1 - (this.MORAL_NEUTRA-m)/this.MORAL_NEUTRA*0.08;
  },

  // aplica variação de moral após a rodada. ctx: {jogou, resultado, nota, foiCraque}
  atualizarMoralRodada(p, ctx){
    let m=this.moralDe(p); ctx=ctx||{};
    if(ctx.jogou){
      m+=1.5;                                        // jogar já anima
      if(ctx.resultado==='v') m+=2.5; else if(ctx.resultado==='d') m-=2.0;
      if(ctx.nota!=null){ m += (ctx.nota-6.0)*1.6; } // nota alta empolga, baixa frustra
      if(ctx.foiCraque) m+=2.0;
      p._semJogar=0;
    } else {
      // ficou de fora: desânimo cresce com o tempo sem minutos
      p._semJogar=(p._semJogar||0)+1;
      m -= 1.0 + Math.min(3.0, p._semJogar*0.5);
    }
    // deriva lentamente pro neutro (evita extremos travados)
    m += (this.MORAL_NEUTRA-m)*0.04;
    p.moral=Math.max(0,Math.min(100,Math.round(m*10)/10));
    return p.moral;
  },

  // status/humor derivado (rótulo + cor). NÃO persistido — sempre recalculado.
  statusJogador(p, ehReserva){
    const m=this.moralDe(p);
    const mg=(p.attrs)?Motor.melhorGeral(p).ov:(p.forca||50);
    const pot=p.potential||mg;
    const jovemPromissor = (p.idade!=null && p.idade<=23 && pot>mg+3);
    if(m<35 && ehReserva) return {txt:'Quer sair',    cor:'var(--loss)',  emoji:'🚪'};
    if(m<40)              return {txt:'Insatisfeito',  cor:'var(--loss)',  emoji:'😤'};
    if(jovemPromissor && m>=55) return {txt:'Em ascensão', cor:'var(--lemon)', emoji:'📈'};
    if(m>=80)             return {txt:'Motivado',     cor:'var(--lemon)', emoji:'🔥'};
    if(m>=60)             return {txt:'Contente',     cor:'var(--lemon)', emoji:'🙂'};
    return {txt:'Neutro', cor:'var(--muted)', emoji:'😐'};
  },
};

/* ---------- FIXTURES ---------- */
function gerarFixtures(n){
  const ids=[...Array(n).keys()]; if(n%2) ids.push(-1);
  const m=ids.length,t=[];
  for(let r=0;r<m-1;r++){ const j=[];
    for(let i=0;i<m/2;i++){ const h=ids[i],a=ids[m-1-i]; if(h!==-1&&a!==-1) j.push(r%2?[a,h]:[h,a]); }
    t.push(j); ids.splice(1,0,ids.pop());
  }
  return t.concat(t.map(j=>j.map(([h,a])=>[a,h])));
}

/* ====================================================================
   MENU / PRÉ-JOGO (Fase 3): login, slots de save, novo jogo
   ==================================================================== */
/* ====================================================================
   ÁUDIO (D4) — tudo sintetizado em WebAudio (zero arquivo de som):
   apitos, gol (torcida explodindo), gol sofrido, cartão, caixa (dinheiro),
   fanfarra de título, clique de UI, murmúrio de torcida durante a partida
   e uma música de menu em loop. Volume de EFEITOS e de MÚSICA ficam no
   aparelho (localStorage), não no save. O contexto só nasce depois do
   primeiro toque/tecla (regra de autoplay dos navegadores).
   ==================================================================== */
/* ---------- ANÚNCIOS (Bloco B, versão WEB) ----------
   Google AdSense — H5 Games Ads (Ad Placement API: adBreak/adConfig). O script do
   AdSense é injetado por Ads.iniciar() só quando o recompensado está liberado.
   ⚠️ H5_APROVADO fica false até o Google aprovar a conta no programa H5 Games Ads:
   chamar adBreak sem aprovação pode dar problema de política na conta. Com false,
   o jogo segue a regra da versão web (§5): bônus concedido sem anúncio.
   Pra testar antes da aprovação: ?adtest=1 na URL (usa o modo de teste do Google,
   que mostra anúncios de mentira; exige o script com data-adbreak-test="on"). */
const Ads={
  H5_APROVADO:false,
  CLIENTE:'ca-pub-9315684481298702',
  teste(){ try{ return /[?&]adtest=1\b/.test(location.search); }catch(e){ return false; } },
  ativo(){ return (this.H5_APROVADO||this.teste()) && typeof window!=='undefined' && typeof window.adBreak==='function'; },
  _iniciado:false,
  iniciar(){
    if(this._iniciado || typeof window==='undefined') return; this._iniciado=true;
    if(!(this.H5_APROVADO||this.teste())) return;
    // O script do AdSense NÃO fica no <head> do jogo (o revisor do AdSense reprovou a tela
    // do jogo como "tela sem conteúdo do editor", dez/2026): só é carregado aqui, quando o
    // anúncio recompensado está liberado. As páginas de conteúdo do site têm o script fixo.
    if(!document.querySelector('script[src*="adsbygoogle.js"]')){
      const s=document.createElement('script'); s.async=true; s.crossOrigin='anonymous';
      s.src='https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client='+this.CLIENTE;
      if(this.teste()) s.setAttribute('data-adbreak-test','on');   // modo de teste do Google
      document.head.appendChild(s);
    }
    window.adsbygoogle=window.adsbygoogle||[];
    if(typeof window.adBreak!=='function') window.adBreak=window.adConfig=function(o){ window.adsbygoogle.push(o); };
    try{ window.adConfig({preloadAdBreaks:'on', sound:'on'}); }catch(e){}
  },
  /* Pede um anúncio recompensado. Resolve com {mostrar(handlers)} quando há anúncio
     pronto, ou null (sem anúncio / API fora / demorou). handlers: viewed (viu até o
     fim → dá a recompensa), dismissed (fechou antes), antes/depois (pausar som). */
  prepararRecompensa(nome, esperaMs=2500){
    this.iniciar();
    return new Promise(res=>{
      if(!this.ativo()) return res(null);
      let decidido=false; const fim=v=>{ if(!decidido){ decidido=true; res(v); } };
      const h={};
      try{
        window.adBreak({ type:'reward', name:nome||'bonus',
          beforeAd:()=>{ h.antes&&h.antes(); },
          afterAd:()=>{ h.depois&&h.depois(); },
          beforeReward:(showAdFn)=>fim({ mostrar:(x)=>{ Object.assign(h,x||{}); showAdFn(); } }),
          adDismissed:()=>{ h.dismissed&&h.dismissed(); },
          adViewed:()=>{ h.viewed&&h.viewed(); },
          adBreakDone:(info)=>{ fim(null); h.done&&h.done(info); } });
      }catch(e){ fim(null); }
      setTimeout(()=>fim(null), esperaMs);
    });
  },
};

const Som={
  CHAVE:'catimba_audio_v1',
  PADRAO:{efeitos:0.7, musica:0.4},
  ctx:null, _cfg:null, _log:[], _musica:null, _querMusica:false, _amb:null, _querAmb:false,
  cfg(){
    if(!this._cfg){ let c={}; try{ c=JSON.parse(localStorage.getItem(this.CHAVE)||'{}')||{}; }catch(e){}
      const n=(v,d)=>{ v=+v; return isFinite(v)?Math.max(0,Math.min(1,v)):d; };
      this._cfg={efeitos:n(c.efeitos,this.PADRAO.efeitos), musica:n(c.musica,this.PADRAO.musica)}; }
    return this._cfg;
  },
  definir(k,v){
    const c=this.cfg(); c[k]=Math.max(0,Math.min(1,+v||0));
    try{ localStorage.setItem(this.CHAVE, JSON.stringify(c)); }catch(e){}
    if(k==='musica'){ if(this._musica) this._musica.g.gain.value=this.volMusica(); if(c.musica>0 && this._querMusica) this.musica(true); if(!c.musica) this._pararMusica(); }
    if(k==='efeitos' && this._amb) this._amb.g.gain.value=0.05*c.efeitos;
  },
  volMusica(){ return 0.16*this.cfg().musica; },
  // cria/retoma o AudioContext no primeiro gesto do usuário
  destravar(){
    try{
      if(!this.ctx){ const AC=window.AudioContext||window.webkitAudioContext; if(!AC) return false; this.ctx=new AC(); }
      if(this.ctx.state==='suspended') this.ctx.resume();
    }catch(e){ return false; }
    if(this._querMusica && !this._musica) this.musica(true);
    if(this._querAmb && !this._amb) this.ambiente(true);
    return true;
  },
  ligarGestos(){
    if(this._ligado) return; this._ligado=true;
    const f=()=>this.destravar();
    ['pointerdown','keydown','touchstart'].forEach(ev=>document.addEventListener(ev,f,{capture:true, passive:true}));
  },
  // ---- blocos de síntese ----
  _saida(vol){ const g=this.ctx.createGain(); g.gain.value=vol; g.connect(this.ctx.destination); return g; },
  _tom(dest, tipo, freq, t0, dur, vol, ataque){
    const c=this.ctx, o=c.createOscillator(), g=c.createGain();
    o.type=tipo; o.frequency.setValueAtTime(freq,t0);
    g.gain.setValueAtTime(0.0001,t0); g.gain.exponentialRampToValueAtTime(vol,t0+(ataque||0.01));
    g.gain.exponentialRampToValueAtTime(0.0001,t0+dur);
    o.connect(g); g.connect(dest); o.start(t0); o.stop(t0+dur+0.05); return o;
  },
  _ruido(seg){
    const c=this.ctx, n=Math.floor(c.sampleRate*seg), b=c.createBuffer(1,n,c.sampleRate), d=b.getChannelData(0);
    for(let i=0;i<n;i++) d[i]=Math.random()*2-1;
    return b;
  },
  _multidao(dest, t0, dur, vol, freq){
    const c=this.ctx, s=c.createBufferSource(), f=c.createBiquadFilter(), g=c.createGain();
    s.buffer=this._ruido(dur+0.1); f.type='bandpass'; f.frequency.value=freq||900; f.Q.value=0.7;
    g.gain.setValueAtTime(0.0001,t0); g.gain.exponentialRampToValueAtTime(vol,t0+0.25);
    g.gain.setValueAtTime(vol,t0+dur*0.55); g.gain.exponentialRampToValueAtTime(0.0001,t0+dur);
    s.connect(f); f.connect(g); g.connect(dest); s.start(t0); s.stop(t0+dur+0.1);
  },
  _apito(dest, t0, dur){
    const o=this._tom(dest,'sine',2900,t0,dur,0.5,0.02);
    const lfo=this.ctx.createOscillator(), lg=this.ctx.createGain();
    lfo.frequency.value=38; lg.gain.value=90; lfo.connect(lg); lg.connect(o.frequency); lfo.start(t0); lfo.stop(t0+dur+0.05);
  },
  // ---- catálogo ----
  SONS:{
    apito(t){ this._apito(this._saida(0.35*t.v), t.t0, 0.35); },
    apitoIntervalo(t){ const d=this._saida(0.35*t.v); this._apito(d,t.t0,0.25); this._apito(d,t.t0+0.35,0.45); },
    apitoFinal(t){ const d=this._saida(0.35*t.v); this._apito(d,t.t0,0.25); this._apito(d,t.t0+0.35,0.25); this._apito(d,t.t0+0.7,0.7); },
    gol(t){ const d=this._saida(t.v);
      this._multidao(d,t.t0,2.6,0.55,800); this._multidao(d,t.t0+0.05,2.4,0.3,1800);
      [523,659,784,1047].forEach((f,i)=>this._tom(d,'square',f,t.t0+0.08*i,0.28,0.05)); },
    golContra(t){ const d=this._saida(t.v); const c=this.ctx, s=c.createBufferSource(), f=c.createBiquadFilter(), g=c.createGain();
      s.buffer=this._ruido(1.4); f.type='lowpass'; f.frequency.setValueAtTime(900,t.t0); f.frequency.exponentialRampToValueAtTime(250,t.t0+1.2);
      g.gain.setValueAtTime(0.0001,t.t0); g.gain.exponentialRampToValueAtTime(0.35,t.t0+0.15); g.gain.exponentialRampToValueAtTime(0.0001,t.t0+1.3);
      s.connect(f); f.connect(g); g.connect(d); s.start(t.t0); s.stop(t.t0+1.4);
      this._tom(d,'triangle',220,t.t0,0.5,0.08); this._tom(d,'triangle',165,t.t0+0.25,0.7,0.08); },
    cartao(t){ const d=this._saida(t.v); this._apito(this._saida(0.25*t.v),t.t0,0.3); this._tom(d,'square',880,t.t0+0.32,0.08,0.05); },
    moeda(t){ const d=this._saida(t.v); this._tom(d,'square',988,t.t0,0.09,0.14); this._tom(d,'square',1319,t.t0+0.08,0.3,0.14); },
    titulo(t){ const d=this._saida(t.v); this._multidao(d,t.t0,3,0.35,900);
      [[523,0],[659,0.15],[784,0.3],[1047,0.45],[784,0.7],[1047,0.85]].forEach(([f,o],i)=>this._tom(d,'square',f,t.t0+o,i===5?0.9:0.2,0.07)); },
    clique(t){ this._tom(this._saida(t.v),'triangle',1400,t.t0,0.04,0.06,0.002); },
  },
  // toca um efeito; retorna false se mudo/sem áudio. _log guarda os últimos (debug/harness).
  tocar(nome){
    const v=this.cfg().efeitos; if(!v || !this.SONS[nome]) return false;
    this._log.push(nome); if(this._log.length>60) this._log.shift();
    if(!this.ctx || this.ctx.state!=='running') return false;
    try{ this.SONS[nome].call(this,{v, t0:this.ctx.currentTime+0.01}); }catch(e){ return false; }
    return true;
  },
  // murmúrio de torcida contínuo durante a partida
  ambiente(on){
    this._querAmb=!!on;
    if(!on){ if(this._amb){ try{ this._amb.s.stop(); }catch(e){} this._amb=null; } return; }
    if(this._amb || !this.ctx || this.ctx.state!=='running') return;
    const c=this.ctx, s=c.createBufferSource(), f=c.createBiquadFilter(), g=c.createGain();
    s.buffer=this._ruido(3); s.loop=true; f.type='bandpass'; f.frequency.value=600; f.Q.value=0.5; g.gain.value=0.05*this.cfg().efeitos;
    s.connect(f); f.connect(g); g.connect(c.destination); s.start(); this._amb={s,g};
  },
  // música de menu: loop Am–F–C–G a 96 bpm (baixo triangular + arpejo quadrado leve)
  musica(on){
    this._querMusica=!!on;
    if(!on){ this._pararMusica(); return; }
    if(this._musica || !this.cfg().musica || !this.ctx || this.ctx.state!=='running') return;
    const c=this.ctx, g=c.createGain(); g.gain.value=this.volMusica(); g.connect(c.destination);
    const ACORDES=[[220,261.6,329.6],[174.6,220,261.6],[261.6,329.6,392],[196,246.9,293.7]];
    const passo=60/96/2;   // colcheia
    const M={g, prox:c.currentTime+0.1, i:0, timer:null};
    const agendar=()=>{
      while(M.prox < c.currentTime+0.4){
        const comp=Math.floor(M.i/8)%4, k=M.i%8, ac=ACORDES[comp];
        this._tom(g,'triangle',ac[0]/2,M.prox,passo*0.9,0.5);
        if(k%2===0 || Math.random()<0.35) this._tom(g,'square',ac[[0,1,2,1,2,1,0,2][k]]*2,M.prox,passo*0.8,0.12);
        if(k===0) this._tom(g,'sine',ac[2]*2,M.prox,passo*7,0.08,0.3);
        M.prox+=passo; M.i++;
      }
    };
    agendar(); M.timer=setInterval(agendar,150); this._musica=M;
  },
  _pararMusica(){ const M=this._musica; if(!M) return; clearInterval(M.timer);
    try{ M.g.gain.setTargetAtTime(0.0001,this.ctx.currentTime,0.15); setTimeout(()=>{ try{ M.g.disconnect(); }catch(e){} },600); }catch(e){}
    this._musica=null; },
};

/* ====================================================================
   D3 — ERROS AMIGÁVEIS: nenhum erro vira tela branca ou mensagem crua.
   • erro inesperado (script/promessa) → modal FLK "o jogo tropeçou" com
     Continuar / Salvar e ir ao menu / Copiar detalhes (1 aviso a cada 15 s);
   • uma aba que falha ao desenhar mostra um cartão com "Tentar de novo"
     e as outras abas seguem funcionando;
   • falha ao carregar do servidor explica em português (sem internet? servidor?)
     e oferece "Tentar de novo".
   Os últimos 20 erros ficam em Erros.log (vão no "Copiar detalhes").
   ==================================================================== */
const Erros={
  log:[], _ultimo:0, _ligado:false,
  registrar(e, onde){
    const msg=String((e&&e.message)||e||'erro desconhecido');
    this.log.push({quando:new Date().toISOString(), onde:onde||'', msg:msg.slice(0,300), pilha:String((e&&e.stack)||'').split('\n').slice(0,5).join(' | ').slice(0,700)});
    if(this.log.length>20) this.log.shift();
  },
  texto(){ return `Catimba FC! — ${navigator.userAgent}\n`+this.log.map(l=>`[${l.quando}] ${l.onde}: ${l.msg}\n  ${l.pilha}`).join('\n'); },
  ehRede(e){ return /Failed to fetch|NetworkError|network|timeout|Load failed|ERR_|fetch/i.test(String((e&&e.message)||e||'')); },
  // mensagem curta e humana pra falhas de carregamento
  amigavel(e, oque){
    return this.ehRede(e)
      ? `Não conseguimos falar com o servidor pra ${oque}. Confira sua internet e tente de novo.`
      : `Não deu pra ${oque} agora. Tente de novo em instantes — se continuar, feche e abra o jogo.`;
  },
  ligar(){
    if(this._ligado) return; this._ligado=true;
    window.addEventListener('error', ev=>{
      if(!ev.error && !ev.message) return;                        // recurso (imagem/script) que não carregou
      if(ev.filename && /^(chrome|moz|safari)-extension:/.test(ev.filename)) return;   // extensão do navegador
      this.tratar(ev.error||ev.message,'script');
    });
    window.addEventListener('unhandledrejection', ev=>this.tratar(ev.reason,'promessa'));
  },
  tratar(e, onde){
    if(e && e._mostrado) return;          // já apareceu num cartão de aba
    this.registrar(e, onde);
    const agora=Date.now(); if(agora-this._ultimo<15000) return; this._ultimo=agora;
    this.mostrar();
  },
  mostrar(){
    if(typeof App==='undefined' || !App.modalFLK || !App.cartaoDecisao) return;
    const ult=this.log[this.log.length-1]||{msg:''}, esc=s=>App.esc?App.esc(s):String(s);
    try{
      App.modalFLK({fila:!!document.getElementById('flkModal'), titulo:'😵 Opa, o jogo tropeçou', corpoHTML:App.cartaoDecisao({
          destaque:{rotulo:'Erro inesperado', titulo:'Sua carreira está segura', tom:'alerta',
            desc:'O último salvamento continua valendo. Dá pra seguir jogando; se alguma tela ficar estranha, salve e volte ao menu.'},
          extraHTML:`<details class="erro-det"><summary>Detalhes técnicos</summary><pre>${esc(ult.msg)}</pre></details>`}),
        botoes:[{txt:'Copiar detalhes', tipo:'sm', onClick:()=>{ try{ navigator.clipboard.writeText(this.texto()); App.toast&&App.toast('Detalhes copiados.'); }catch(err){} return true; }},
                {txt:'Salvar e ir ao menu', tipo:'sm', onClick:()=>{ App.irMenuPrincipal(); }},
                {txt:'Continuar', tipo:'primary'}]});
    }catch(err){}
  },
  // cartão no lugar de uma aba que não desenhou
  cartaoTela(aba){
    return `<div class="erro-card"><div class="erro-ic">🧯</div><b>Essa tela não abriu</b>
      <span>Algo deu errado ao montar ${aba?`a aba <i>${aba}</i>`:'esta parte'}. O resto do jogo segue normal e sua carreira está salva.</span>
      <div class="btn-row"><button class="btn primary sm" data-erro-retry="${aba||''}">Tentar de novo</button><button class="btn sm" data-erro-menu>Salvar e ir ao menu</button></div></div>`;
  },
};

const Menu={
  user:null,            // objeto do Supabase auth, ou null
  convidado:false,      // true = jogando sem conta (save em localStorage)
  slot:null,            // slot escolhido ('1'|'2'|'3')
  _ofertas:[], _ofertaIdx:0,

  el(){ return document.getElementById('preBody'); },
  foot(t){ const f=document.getElementById('preFoot'); if(f) f.innerHTML=t||''; },
  sub(t){ const s=document.getElementById('preSub'); if(s) s.textContent=t; },
  msg(txt,tipo){ return `<div class="pre-msg ${tipo||'info'}">${txt}</div>`; },

  mostrar(){ document.getElementById('preGame').classList.remove('hidden');
             document.getElementById('gameWrap').classList.add('hidden'); Som.ligarGestos(); Som.musica(true); },
  esconder(){ document.getElementById('preGame').classList.add('hidden');
              document.getElementById('gameWrap').classList.remove('hidden'); Som.musica(false); },

  // ---------- entrada ----------
  async iniciar(){
    this.mostrar();
    // já tem sessão ativa?
    try{
      const {data}=await App.sb.auth.getSession();
      if(data && data.session){ this.user=data.session.user; return this.telaMenu(); }
    }catch(e){}
    this.telaEntrada();
  },

  // ---------- ENTRADA (D1): jogar primeiro, conta depois ----------
  // O jogador novo não deve bater num formulário de login. "Jogar agora" entra
  // como convidado; se ainda não há nenhuma carreira neste aparelho, vai direto
  // escolher o clube (sem passar pela tela de slots).
  telaEntrada(){
    this.sub('manager de futebol');
    this.el().innerHTML=`
      <div class="pre-card">
        <div class="pre-title">Bora treinar?</div>
        <div class="pre-hint">Assuma um clube da Série D, monte o time e leve ele até o topo do futebol brasileiro.</div>
        <button class="pre-btn" id="btnJogarAgora">▶ Jogar agora</button>
        <div class="pre-sep"><span>já tem carreira salva na nuvem?</span></div>
        <button class="pre-btn ghost" id="btnIrLogin">Entrar na minha conta</button>
        <button class="pre-btn ghost" id="btnIrCriar">Criar uma conta</button>
      </div>`;
    this.foot('Sem conta, o jogo salva só neste aparelho. Crie uma conta quando quiser para salvar na nuvem e aparecer no ranking.');
    document.getElementById('btnJogarAgora').onclick=()=>this.jogarAgora();
    document.getElementById('btnIrLogin').onclick=()=>this.telaLogin();
    document.getElementById('btnIrCriar').onclick=()=>this.telaCadastro();
  },
  async jogarAgora(){
    this.convidado=true; this.user=null;
    const saves=await this.listarSaves();
    if(!Object.keys(saves).length) return this.telaNovoJogo('1');   // 1ª vez: direto pro clube
    this.telaMenu();
  },

  // ---------- LOGIN ----------
  telaLogin(erro){
    this.sub('entrar na sua conta');
    this.el().innerHTML=`
      <div class="pre-card">
        <div class="pre-title">Entrar</div>
        <div class="pre-hint">Use a conta que você já criou para continuar sua carreira.</div>
        <div class="field-in"><label>E-mail</label><input id="mEmail" type="email" autocomplete="email" placeholder="voce@email.com"></div>
        <div class="field-in"><label>Senha</label><input id="mSenha" type="password" autocomplete="current-password" placeholder="sua senha"></div>
        <button class="pre-btn" id="btnEntrar">Entrar</button>
        ${erro?this.msg(erro,'err'):''}
        <div class="pre-sep"><span>ainda não tem conta?</span></div>
        <button class="pre-btn ghost" id="btnIrCriar">Criar uma conta</button>
        <button class="pre-btn ghost" id="btnConvidado">Jogar sem conta</button>
        <button class="pre-btn ghost" id="btnVoltarEntrada">Voltar</button>
      </div>`;
    this.foot('Sem conta, o jogo salva só neste aparelho.');
    const email=()=>document.getElementById('mEmail').value.trim();
    const senha=()=>document.getElementById('mSenha').value;
    document.getElementById('btnEntrar').onclick=()=>this.entrar(email(),senha());
    document.getElementById('btnIrCriar').onclick=()=>this.telaCadastro();
    document.getElementById('btnConvidado').onclick=()=>this.jogarAgora();
    document.getElementById('btnVoltarEntrada').onclick=()=>this.telaEntrada();
    document.getElementById('mSenha').onkeydown=(e)=>{ if(e.key==='Enter') this.entrar(email(),senha()); };
  },

  // ---------- CADASTRO (tela separada) ----------
  telaCadastro(erro){
    this.sub('criar sua conta');
    this.el().innerHTML=`
      <div class="pre-card">
        <div class="pre-title">Criar conta</div>
        <div class="pre-hint">Sua carreira fica salva na nuvem e você joga de qualquer dispositivo.</div>
        <div class="field-in"><label>E-mail</label><input id="cEmail" type="email" autocomplete="email" placeholder="voce@email.com"></div>
        <div class="field-in"><label>Criar uma senha</label><input id="cSenha" type="password" autocomplete="new-password" placeholder="mínimo 6 caracteres"></div>
        <div class="field-in"><label>Repita a senha</label><input id="cSenha2" type="password" autocomplete="new-password" placeholder="digite de novo"></div>
        <button class="pre-btn" id="btnCriarConta">Criar conta e jogar</button>
        ${erro?this.msg(erro,'err'):''}
        <div class="pre-sep"><span>já tem conta?</span></div>
        <button class="pre-btn ghost" id="btnIrLogin">Voltar para o login</button>
      </div>`;
    this.foot('');
    const g=id=>document.getElementById(id).value;
    document.getElementById('btnCriarConta').onclick=()=>{
      const e=g('cEmail').trim(), s=g('cSenha'), s2=g('cSenha2');
      if(s!==s2) return this.telaCadastro('As senhas não são iguais.');
      this.criarConta(e,s);
    };
    document.getElementById('btnIrLogin').onclick=()=>this.telaLogin();
    document.getElementById('cSenha2').onkeydown=(ev)=>{ if(ev.key==='Enter') document.getElementById('btnCriarConta').click(); };
  },
  async entrar(email,senha){
    if(!email||!senha) return this.telaLogin('Preencha e-mail e senha.');
    this.el().innerHTML=`<div class="pre-card">${this.msg('Entrando...','info')}</div>`;
    try{
      const {data,error}=await App.sb.auth.signInWithPassword({email,password:senha});
      if(error) throw error;
      this.user=data.user; this.convidado=false; this.telaMenu();
    }catch(e){ this.telaLogin(this.traduzErro(e.message)); }
  },
  async criarConta(email,senha){
    if(!email||!senha) return this.telaCadastro('Preencha e-mail e senha.');
    if(senha.length<6) return this.telaCadastro('A senha precisa de pelo menos 6 caracteres.');
    this.el().innerHTML=`<div class="pre-card">${this.msg('Criando conta...','info')}</div>`;
    try{
      // o link de confirmação volta pra onde o jogo está hospedado (precisa estar
      // na lista de Redirect URLs do Supabase Auth; senão cai no Site URL)
      const volta=/^https?:/.test(location.protocol)?location.origin+location.pathname:undefined;
      const {data,error}=await App.sb.auth.signUp({email,password:senha,options:volta?{emailRedirectTo:volta}:undefined});
      if(error) throw error;
      if(data.user && !data.session){
        // confirmação de e-mail está ligada no projeto
        this.el().innerHTML=`<div class="pre-card">
          <div class="pre-title">Confirme seu e-mail</div>
          <div class="pre-hint">Enviamos um link para <b>${email}</b>. Confirme e volte aqui para entrar.</div>
          <button class="pre-btn" id="btnVoltar">Voltar</button></div>`;
        document.getElementById('btnVoltar').onclick=()=>this.telaLogin();
        return;
      }
      this.user=data.user; this.convidado=false; this.telaMenu();
    }catch(e){ this.telaCadastro(this.traduzErro(e.message)); }
  },
  traduzErro(m){
    if(/Invalid login/i.test(m)) return 'E-mail ou senha incorretos.';
    if(/already registered|already exists/i.test(m)) return 'Esse e-mail já tem conta. Tente entrar.';
    if(/Password should be/i.test(m)) return 'A senha precisa de pelo menos 6 caracteres.';
    if(/Unable to validate email|invalid format/i.test(m)) return 'E-mail inválido.';
    // servidor fora (projeto pausado, sem internet, 5xx): mensagem humana, não "Failed to fetch"
    if(Erros.ehRede(m) || /\b5\d\d\b|unavailable|upstream|paused|gateway|\{\}/i.test(m) || !m)
      return 'Não conseguimos falar com o servidor agora. Tente de novo em alguns minutos — ou jogue sem conta enquanto isso.';
    return m;
  },
  async sair(){
    try{ await App.sb.auth.signOut(); }catch(e){}
    this.user=null; this.convidado=false; this.slot=null; this.telaEntrada();
  },

  // ---------- MENU PRINCIPAL ----------
  async telaMenu(){
    const quem = this.convidado ? 'convidado' : (this.user?.email||'');
    this.sub('menu principal');
    this.el().innerHTML=`<div class="pre-card"><div class="pre-title">Carregando saves...</div></div>`;
    const saves=await this.listarSaves();
    const fora=!this.convidado && saves._nuvemFora;
    // nuvem fora e nada guardado no aparelho: não mostra slots (vazios enganariam e
    // começar carreira ali sobrescreveria a da nuvem quando ela voltar)
    if(fora && !saves._soPendentes) return this.telaNuvemFora();
    this.el().innerHTML=`
      <div class="pre-card wide">
        <div class="pre-title">Suas carreiras</div>
        <div class="pre-hint">${fora?'Continue de onde parou neste aparelho.':'Escolha um slot para continuar ou começar uma nova carreira.'}</div>
        ${[1,2,3].map(n=>{
          const s=saves[n];
          return s
            ? `<div class="save-slot" data-slot="${n}">
                 <div class="save-slot-n">${n}</div>
                 <div class="save-slot-info">
                   <div class="save-slot-clube">${s.clube||'Carreira'}</div>
                   <div class="save-slot-meta">Temporada ${s.temporada} · Rodada ${s.rodada} · ${s.quando}</div>
                 </div>
                 ${fora?'':`<button class="save-slot-del" data-del="${n}">apagar</button>`}
               </div>`
            : fora
            ? `<div class="save-slot vazio">
                 <div class="save-slot-n">${n}</div>
                 <div class="save-slot-info"><div class="save-slot-clube">— indisponível até a nuvem voltar —</div></div>
               </div>`
            : `<div class="save-slot vazio" data-novo="${n}">
                 <div class="save-slot-n">${n}</div>
                 <div class="save-slot-info"><div class="save-slot-clube">— slot vazio · clique para começar —</div></div>
               </div>`;
        }).join('')}
        ${this.convidado?this.msg('Modo convidado: o save fica só neste dispositivo. Crie uma conta para salvar na nuvem.','info'):''}
        ${fora?this.msg('☁️ A nuvem está fora do ar agora. Você continua jogando: o jogo guarda neste aparelho e manda pra nuvem sozinho quando ela voltar.','info'):''}
        <div class="pre-sep"><span>${this.convidado?'quer salvar na nuvem?':'conectado como '+(this.user?.email||'')}</span></div>
        <button class="pre-btn ghost" id="btnSairMenu">${this.convidado?'Criar conta / entrar':'Sair da conta'}</button>
      </div>`;
    this.foot('');
    document.getElementById('btnSairMenu').onclick=()=>this.sair();
    this.el().querySelectorAll('[data-slot]').forEach(d=>d.onclick=(ev)=>{
      if(ev.target.dataset.del) return;
      this.carregarSlot(d.dataset.slot);
    });
    this.el().querySelectorAll('[data-novo]').forEach(d=>d.onclick=()=>this.telaNovoJogo(d.dataset.novo));
    this.el().querySelectorAll('[data-del]').forEach(b=>b.onclick=async(ev)=>{
      ev.stopPropagation();
      const slot=b.dataset.del, info=(saves[slot]||{});
      App.modalFLK({titulo:'Apagar carreira?', corpoHTML:App.cartaoDecisao({
          destaque:{rotulo:`Slot ${slot}`, titulo:App.esc(info.clube||'Carreira'), desc:`Temporada ${info.temporada||'–'} · Rodada ${info.rodada||'–'}`, tom:'alerta'},
          aviso:'⚠️ Não dá pra desfazer.'}),
        botoes:[{txt:'Cancelar', tipo:'sm'},
                {txt:'Apagar carreira', tipo:'danger', onClick:()=>{ this.apagarSave(slot).then(()=>this.telaMenu()); }}]});
    });
  },

  // ---------- NUVEM FORA DO AR (Supabase pausado / sem resposta) ----------
  // Logado, mas não dá pra ler os saves. Nada de slots vazios: a carreira está segura
  // na nuvem. Oferece tentar de novo ou jogar como convidado (save neste aparelho).
  telaNuvemFora(){
    this.sub('nuvem fora do ar');
    this.el().innerHTML=`
      <div class="pre-card">
        <div class="pre-title">Nuvem fora do ar</div>
        <div class="pre-hint">Não conseguimos falar com o servidor agora. <b>Sua carreira continua salva na nuvem</b> — nada foi perdido. Costuma voltar em alguns minutos.</div>
        <button class="pre-btn" id="btnNuvemRetry">Tentar de novo</button>
        <button class="pre-btn ghost" id="btnNuvemConvidado">Jogar sem conta enquanto isso</button>
        <button class="pre-btn ghost" id="btnNuvemSair">Sair da conta</button>
      </div>`;
    this.foot('Sem conta, a carreira é outra e fica só neste aparelho.');
    document.getElementById('btnNuvemRetry').onclick=()=>this.telaMenu();
    document.getElementById('btnNuvemConvidado').onclick=()=>this.jogarAgora();
    document.getElementById('btnNuvemSair').onclick=()=>this.sair();
  },

  // ---------- NOVO JOGO: escolha entre 7 clubes da Série D ----------
  async telaNovoJogo(slot){
    this.slot=slot;
    this.sub('nova carreira');
    this.el().innerHTML=`<div class="pre-card">${this.msg('Carregando clubes...','info')}</div>`;
    try{
      if(!App.provider) App.provider=new SupabaseProvider(App.SUP_URL,App.SUP_KEY);
      await App.novaTemporada(['A','B','C','D']);   // carrega todas as divisões (pipeline)
    }catch(e){ Erros.registrar(e,'carregar clubes');
      this.el().innerHTML=`<div class="pre-card">${this.msg(Erros.amigavel(e,'carregar os clubes'),'err')}
        <button class="pre-btn" id="btnRetry">Tentar de novo</button><button class="pre-btn ghost" onclick="Menu.telaMenu()">Voltar</button></div>`;
      document.getElementById('btnRetry').onclick=()=>this.telaNovoJogo(slot); return; }
    // arco de carreira: a primeira carreira começa na Série D (última divisão)
    const elegiveis=App.teams.map((t,i)=>({i,t})).filter(o=>o.t.divisao==='D');
    const pool=elegiveis.length?elegiveis:App.teams.map((t,i)=>({i,t}));
    // sorteia 5 (ou menos, se o pool for pequeno) e lista SÓ eles
    const sorteados=[...pool].sort(()=>Math.random()-0.5).slice(0, Math.min(5, pool.length));
    this._selTimes=sorteados.map(({i})=>({i, f:this.forcaTime(i)}));
    this.mostrarSelecaoTimes();
  },
  forcaTime(i){
    const t=App.teams[i]; if(!t) return 0;
    const ovs=t.players.map(p=>Motor.melhorGeral(p).ov).sort((a,b)=>b-a).slice(0,11);
    return ovs.reduce((a,b)=>a+b,0)/Math.max(1,ovs.length);
  },
  nivelTime(f){ return f>=73?'Meio de tabela':f>=68?'Modesto':'Em reconstrução'; },
  // lista os 7 clubes sorteados, um por linha, para escolha direta
  mostrarSelecaoTimes(){
    const linhas=this._selTimes.map(o=>{
      const t=App.teams[o.i];
      return `<button class="clube-lin" data-ti="${o.i}">
          <span class="clube-escudo">${App.escudoHTML(t,40)}</span>
          <span class="clube-info">
            <span class="clube-nome">${t.nome}</span>
            <span class="clube-tag">${this.nivelTime(o.f)}</span>
          </span>
          <span class="clube-metas">
            <span class="clube-meta"><b>${o.f.toFixed(1)}</b><small>força</small></span>
            <span class="clube-meta"><b>${App.fmtReais(t.saldo||0)}</b><small>caixa</small></span>
            <span class="clube-meta"><b>${t.players.length}</b><small>atletas</small></span>
          </span>
          <span class="clube-go">Assumir ▸</span>
        </button>`;
    }).join('');
    this.el().innerHTML=`
      <div class="pre-card pre-card-wide">
        <div class="pre-title">Escolha seu clube</div>
        <div class="pre-hint">Todo treinador começa por baixo, na Série D. Estes 5 clubes procuram comando — escolha um. (Quer outros? Recomece o Novo Jogo.)</div>
        <div class="clube-lista">${linhas}</div>
        <button class="pre-btn ghost" id="btnVoltarMenu">Voltar</button>
      </div>`;
    this.foot('');
    this.el().querySelectorAll('.clube-lin').forEach(b=>b.onclick=()=>this.comecarCarreira(+b.dataset.ti));
    document.getElementById('btnVoltarMenu').onclick=()=>this.telaMenu();
  },
  // (fluxo de DEMISSÃO ainda usa proposta única — mantido)
  mostrarOferta(){
    const o=this._ofertas[this._ofertaIdx];
    const t=App.teams[o.i];
    const nivel = o.f>=73?'Time de meio de tabela':o.f>=68?'Time modesto':'Time em reconstrução';
    const restantes=this._ofertas.length-this._ofertaIdx-1;
    this.el().innerHTML=`
      <div class="pre-card">
        <div class="pre-title">Proposta de trabalho</div>
        <div class="pre-hint">Todo treinador começa por baixo. Faça bonito e os grandes vêm atrás.</div>
        <div class="oferta">
          <div class="oferta-escudo">${App.escudoHTML(t,64)}</div>
          <div class="oferta-nome">${t.nome}</div>
          <div class="oferta-tag">${nivel}</div>
          <div class="oferta-meta" style="margin-top:14px">
            Força do elenco: <b>${o.f.toFixed(1)}</b><br>
            Caixa: <b>${App.fmtReais(t.saldo||0)}</b><br>
            Elenco: <b>${t.players.length} atletas</b>
          </div>
        </div>
        <button class="pre-btn" id="btnAceitar">Assumir o comando</button>
        <button class="pre-btn ghost" id="btnOutra" ${restantes<=0?'disabled':''}>
          Ver outra proposta${restantes>0?` (${restantes})`:''}</button>
        <button class="pre-btn ghost" id="btnVoltarMenu">Voltar</button>
      </div>`;
    this.foot('');
    document.getElementById('btnAceitar').onclick=()=>this.comecarCarreira(o.i);
    document.getElementById('btnOutra').onclick=()=>{ this._ofertaIdx++; this.mostrarOferta(); };
    document.getElementById('btnVoltarMenu').onclick=()=>this.telaMenu();
  },
  // demissão: oferece clube fraco SEM recarregar o banco (times já estão em memória).
  // O treinador recomeça uma temporada nova naquele slot, num clube pequeno.
  retomarNovaCarreira(){
    this.mostrar();               // reexibe o container de pré-jogo por cima do jogo
    this.sub('livre no mercado');
    // só clubes das divisões mais baixas carregadas (arco de carreira: recomeça por baixo)
    const divsBaixas=['D','C'].filter(d=>App.teams.some(t=>t.divisao===d));
    const elegiveis=App.teams.map((t,i)=>({i,t})).filter(o=> divsBaixas.length? divsBaixas.includes(o.t.divisao) : true);
    const forcas=elegiveis.map(({i})=>({i, f:this.forcaTime(i)}));
    // 60% mais fracos, embaralhados
    forcas.sort((a,b)=>a.f-b.f);
    const corte=Math.max(1,Math.floor(forcas.length*0.6));
    this._ofertas=forcas.slice(0,corte).sort(()=>Math.random()-0.5);
    this._ofertaIdx=0;
    this._demissaoFlow=true;
    this.mostrarOferta();
  },
  async comecarCarreira(ti){
    App.torcida=App.TORCIDA_NEUTRA;   // torcida é do clube: clube novo, humor neutro
    const novoJogo=!this._demissaoFlow;
    if(novoJogo) App.zerarCarreira();  // 2ª carreira na mesma sessão não herda nada da 1ª
    App.myTeam=ti; App.squadView=ti;
    App.slotAtual=this.slot; App.userId=this.user?.id||null; App.convidado=this.convidado;
    App.confianca=App.CONF_INICIAL;    // voto de confiança inicial (60/100)
    App.demitido=false;
    // fluxo de DEMISSÃO: recomeça uma temporada limpa no clube novo (zera tabela/competição)
    if(this._demissaoFlow){
      this._demissaoFlow=false;
      App.temporada=1;
      App.reiniciarTemporadaPara(ti);
    } else {
      // novo jogo: a temporada foi montada com myTeam=0 (Série A). Agora que o clube
      // foi escolhido, re-sincroniza a liga ativa para a divisão DELE (senão a Arena
      // e o recado do presidente ficam presos na Série A).
      App.sincronizarDivisaoAtiva();
    }
    App.escalarMelhor(ti);             // já entra com o melhor 11 montado (evita time incompleto)
    App.criarEstadual();               // pré-temporada: estadual opcional
    this.esconder();
    App.renderShell(); App.showTab('escala');
    App.salvarSupabase(true);
    if(novoJogo) Tutorial.aoComecarCarreira();   // D1: boas-vindas + tour (1ª vez no aparelho)
  },

  // ---------- persistência dos slots ----------
  async listarSaves(){
    const out={};
    if(this.convidado){
      [1,2,3].forEach(n=>{
        try{
          const raw=localStorage.getItem('flk_save_'+n); if(!raw) return;
          const s=JSON.parse(raw);
          out[n]={clube:s.clube, temporada:s.temporada, rodada:s.rodada, quando:this.quando(s.updated_at)};
        }catch(e){}
      });
      return out;
    }
    try{
      // o supabase-js não lança em falha de rede/servidor: devolve {error}. Antes isso
      // virava "nenhum save" e o jogador via os slots VAZIOS (e podia começar outra
      // carreira por cima da que está na nuvem). Agora vira aviso de nuvem fora do ar.
      const {data,error}=await App.sb.from('game_save')
        .select('slot,temporada,rodada,my_team,updated_at').eq('user_id',this.user.id);
      if(error) throw error;
      (data||[]).forEach(r=>{
        out[r.slot]={clube:(App.teams&&App.teams[r.my_team]?.nome)||'Carreira',
          temporada:r.temporada, rodada:r.rodada, quando:this.quando(r.updated_at)};
      });
    }catch(e){
      Erros.registrar(e,'listar saves');
      // sem a nuvem, mostra o que está guardado neste aparelho esperando subir
      const pend=App.lerPendentes(this.user.id);
      if(!Object.keys(pend).length) return {_nuvemFora:true};
      Object.entries(pend).forEach(([n,p])=>{
        out[n]={clube:p.clube||'Carreira', temporada:p.temporada, rodada:p.rodada,
          quando:this.quando(p.updated_at)+' · no aparelho'};
      });
      out._nuvemFora=true; out._soPendentes=true;
    }
    return out;
  },
  quando(iso){
    if(!iso) return '';
    const d=new Date(iso), h=Math.round((Date.now()-d.getTime())/36e5);
    if(h<1) return 'agora há pouco';
    if(h<24) return `há ${h}h`;
    return `há ${Math.round(h/24)}d`;
  },
  async apagarSave(slot){
    if(this.convidado){ localStorage.removeItem('flk_save_'+slot); return; }
    try{ await App.sb.from('game_save').delete().eq('user_id',this.user.id).eq('slot',String(slot)); }catch(e){}
    App.apagarPendente(this.user.id, slot);
  },
  async carregarSlot(slot){
    this.slot=slot;
    this.el().innerHTML=`<div class="pre-card">${this.msg('Carregando carreira...','info')}</div>`;
    try{
      if(!App.provider) App.provider=new SupabaseProvider(App.SUP_URL,App.SUP_KEY);
      await App.novaTemporada(['A','B','C','D']);
      App.slotAtual=slot; App.userId=this.user?.id||null; App.convidado=this.convidado;
      let estado=null, sig=null, subir=false;
      if(this.convidado){
        const raw=localStorage.getItem('flk_save_'+slot);
        if(raw){ const env=JSON.parse(raw); sig=env.sig||null;
          estado = env.estadoZ ? JSON.parse(await App.descomprimir(env.estadoZ)) : env.estado; }
      } else {
        const {data,error}=await App.sb.from('game_save').select('estado,updated_at')
          .eq('user_id',this.user.id).eq('slot',String(slot)).maybeSingle();
        // cópia guardada no aparelho quando a nuvem caiu (ver App.salvarSupabase)
        const pend=App.lerPendentes(this.user.id)[slot]||null;
        if(error && !pend) throw error;   // sem nuvem e sem cópia: tela de "tentar de novo" (NÃO começa do zero)
        const pendMaisNovo = pend && (error || !data || new Date(pend.updated_at) > new Date(data.updated_at||0));
        if(pendMaisNovo){
          subir=!error;   // nuvem de volta: manda a cópia do aparelho já
          estado=JSON.parse(await App.descomprimir(pend.estadoZ)); sig=pend.sig||null;
        } else {
          estado=data?.estado||null;
          // C1: a assinatura vem embutida no envelope como _sig; separa antes de aplicar
          if(estado && estado._sig!==undefined){ sig=estado._sig; estado={...estado}; delete estado._sig; }
        }
      }
      // C1: confere a assinatura HMAC. O veredito alimenta o ranking (C3) — save
      // não-assinado/adulterado entra no placar CARIMBADO como suspeito, não é barrado.
      App._saveAssinado = estado ? await App.conferirAssinatura(estado, sig) : true;
      let aplicado={ok:true};
      if(estado) aplicado=App.aplicarSnapshot(estado)||{ok:true};
      // save inválido/incompatível: começa uma temporada nova neste slot (aviso já dado)
      if(!aplicado.ok || App.teams.some(t=>!t.players.length)){
        App.myTeam=0; App.squadView=0;
        App.montarTemporada();
        this.esconder(); App.renderShell(); App.showTab('escala');
        return;
      }
      this.esconder();
      App.renderShell(); App.showTab('escala');
      if(subir) App.salvarSupabase(true);
    }catch(e){
      Erros.registrar(e,'carregar carreira');
      this.el().innerHTML=`<div class="pre-card">${this.msg(Erros.amigavel(e,'carregar sua carreira'),'err')}
        <button class="pre-btn" id="btnRetry">Tentar de novo</button><button class="pre-btn ghost" onclick="Menu.telaMenu()">Voltar</button></div>`;
      document.getElementById('btnRetry').onclick=()=>this.carregarSlot(slot);
    }
  },
};

/* ====================================================================
   COMPETIÇÃO — formatos de disputa (pontos corridos e Série D)
   Série D: 96 times, 16 grupos de 6 (turno e returno = 10 rodadas),
   2 melhores de cada grupo avançam (32), mata-mata ida e volta,
   4 semifinalistas sobem + 2 vagas em repescagem entre os eliminados
   nas quartas = 6 acessos. Sem rebaixamento.
   ==================================================================== */
// Configuração de formato por divisão (data-driven — Fase 1).
// Para chegar às 10 divisões do regras_jogo_cartas.md no futuro, basta estender
// esta tabela; a lógica de competição lê daqui, não tem números hard-coded.
// Regra de consistência: os `acessos` de uma divisão devem casar com o `rebaixa`
// da divisão imediatamente acima, senão os tamanhos das séries derivam a cada
// temporada (ver harness de regressão de divisões).
const FORMATO_DIVISOES={
  A:{tipo:'pontos', acessos:4, rebaixa:4},                                   // topo: acessos ignorado
  B:{tipo:'pontos', acessos:4, rebaixa:4},
  C:{tipo:'pontos', acessos:4, rebaixa:6},                                   // cai 6 = casa com os 6 da D
  // Balanceamento (05/10/2026): avançavam 4 de 6 (64 times, 4 mata-matas até o acesso) e
  // subir virava sorteio — o mais forte da Série D não subiu em 5 de 5 temporadas. Com 2
  // por grupo a fase de grupos vale e o acesso pede 3 mata-matas.
  D:{tipo:'grupos', nGrupos:16, porGrupo:6, avancamPorGrupo:2, acessos:6, rebaixa:0}, // base
};

const Competicao={
  // ---------- formato por divisão ----------
  formatoDe(divisao){
    // Lê da tabela data-driven FORMATO_DIVISOES. Fallback defensivo p/ divisão
    // desconhecida (pontos corridos 4/4), para nunca quebrar em save antigo.
    const f=FORMATO_DIVISOES[divisao];
    if(f) return Object.assign({}, f);
    return {tipo:'pontos', acessos:4, rebaixa:4};
  },

  // ---------- FASE DE GRUPOS ----------
  // distribui os índices em N grupos por POTES: ordena por força, fatia em potes
  // e sorteia dentro de cada pote — equilibra as chaves mas muda a cada temporada.
  montarGrupos(indices, nGrupos, forcaDe){
    const ord=[...indices].sort((a,b)=>forcaDe(b)-forcaDe(a));
    const porGrupo=Math.ceil(ord.length/nGrupos);
    const g=Array.from({length:nGrupos},()=>[]);
    for(let pote=0; pote<porGrupo; pote++){
      // times deste pote, embaralhados
      const fatia=ord.slice(pote*nGrupos,(pote+1)*nGrupos).sort(()=>Math.random()-0.5);
      // serpentina entre potes evita que o mesmo grupo pegue sempre o melhor
      const ordemGrupos=pote%2? [...Array(nGrupos).keys()].reverse() : [...Array(nGrupos).keys()];
      fatia.forEach((idx,k)=>{ g[ordemGrupos[k]].push(idx); });
    }
    return g;
  },

  // fixtures de turno e returno DENTRO de cada grupo, mesclando as rodadas
  // (todos os grupos jogam a mesma rodada). Retorna array de rodadas; cada rodada = [[h,a],...]
  fixturesGrupos(grupos){
    const porGrupo=grupos.map(g=>this.roundRobin(g));
    const nRod=Math.max(...porGrupo.map(f=>f.length));
    const out=[];
    for(let r=0;r<nRod;r++){
      const rodada=[];
      porGrupo.forEach(f=>{ if(f[r]) rodada.push(...f[r]); });
      out.push(rodada);
    }
    return out;
  },
  // pontos corridos (ida e volta) entre os índices reais de uma divisão inteira
  roundRobinIdx(ids){ return this.roundRobin(ids); },
  // turno e returno de um grupo (recebe os índices reais dos times)
  roundRobin(ids){
    const arr=[...ids]; if(arr.length%2) arr.push(-1);
    const m=arr.length, t=[];
    for(let r=0;r<m-1;r++){
      const j=[];
      for(let i=0;i<m/2;i++){
        const h=arr[i], a=arr[m-1-i];
        if(h!==-1&&a!==-1) j.push(r%2?[a,h]:[h,a]);
      }
      t.push(j); arr.splice(1,0,arr.pop());
    }
    return t.concat(t.map(j=>j.map(([h,a])=>[a,h])));
  },

  // classificação DENTRO de um grupo (usa o stats global do App)
  classificarGrupo(stats, grupo, nomeDe){
    return grupo.map(i=>stats.find(s=>s.i===i)).filter(Boolean)
      .sort((a,b)=> b.pts-a.pts || (b.gp-b.gc)-(a.gp-a.gc) || b.gp-a.gp
                 || nomeDe(a.i).localeCompare(nomeDe(b.i)));
  },

  // ---------- MATA-MATA ----------
  // monta os confrontos da 2ª fase: melhor colocado de um grupo x pior classificado do grupo espelho (cruzado)
  montarMataMata(grupos, stats, nomeDe, avancam){
    const class1=grupos.map(g=>this.classificarGrupo(stats,g,nomeDe));
    const classificados=[];
    class1.forEach((c,gi)=>c.slice(0,avancam).forEach((s,pos)=>classificados.push({i:s.i, grupo:gi, pos})));
    // cruzamento: o k-ésimo do grupo G enfrenta o (avancam−1−k)-ésimo do grupo espelhado
    // (avancam=4: 1º×4º e 2º×3º; avancam=2: 1º×2º) — o melhor colocado pega o pior
    const pares=[];
    const n=grupos.length;
    for(let gi=0; gi<n; gi++){
      const espelho=n-1-gi;
      for(let k=0; k<Math.floor(avancam/2); k++){
        const a=classificados.find(c=>c.grupo===gi && c.pos===k);
        const b=classificados.find(c=>c.grupo===espelho && c.pos===avancam-1-k);
        if(a&&b) pares.push([a.i,b.i]);
      }
    }
    return pares.slice(0, classificados.length/2);
  },

  // resolve um confronto de ida e volta. jogos = [{h,a,gc,gf},{...}]
  // Critério: soma dos gols; empate → melhor campanha (quem foi mandante na volta avança)
  vencedorDoConfronto(mandante, visitante, jogos){
    let gM=0, gV=0;
    jogos.forEach(j=>{
      if(j.h===mandante){ gM+=j.gc; gV+=j.gf; } else { gV+=j.gc; gM+=j.gf; }
    });
    if(gM>gV) return {vencedor:mandante, perdedor:visitante, gM, gV};
    if(gV>gM) return {vencedor:visitante, perdedor:mandante, gM, gV};
    // empate no agregado: decide nos pênaltis (aleatório, com leve vantagem do mandante da volta)
    const penM=Math.random()<0.55;
    return {vencedor:penM?mandante:visitante, perdedor:penM?visitante:mandante, gM, gV, penaltis:true};
  },

  // nome da fase pelo número de confrontos restantes
  nomeFase(nTimes){
    // a 1ª fase do mata-mata é sempre a "Segunda Fase" (a primeira é a de grupos)
    const inicio=FORMATO_DIVISOES.D.nGrupos*FORMATO_DIVISOES.D.avancamPorGrupo;
    if(nTimes===inicio && nTimes>16) return 'Segunda Fase';
    return ({64:'Segunda Fase',32:'Terceira Fase',16:'Oitavas de final',
             8:'Quartas de final',4:'Semifinal',2:'Final'})[nTimes] || `Fase de ${nTimes}`;
  },

  // ---------- ACESSO ----------
  // Série D: os 4 semifinalistas sobem; +2 em repescagem entre os 4 eliminados nas quartas.
  acessosSerieD(semifinalistas, eliminadosQuartas){
    const sobem=[...semifinalistas];
    // repescagem: 2 confrontos entre os 4 eliminados nas quartas
    const rep=[];
    if(eliminadosQuartas.length>=4){
      rep.push([eliminadosQuartas[0],eliminadosQuartas[3]]);
      rep.push([eliminadosQuartas[1],eliminadosQuartas[2]]);
    }
    return {sobem, repescagem:rep};
  },
};

/* ====================================================================
   OBJETIVOS (A3) — modelo híbrido
   • PRINCIPAL: meta da diretoria, derivada do formato da divisão. Avaliada
     no FIM da temporada. Cumprir dá bônus grande + confiança; falhar tira
     confiança. Conversa com o sistema de confiança existente.
   • SECUNDÁRIOS: 3 desafios rotativos sorteados por temporada, com progresso
     a cada rodada e pagamento ao concluir. São o gancho dos ads recompensados
     (Bloco B): concluiu → oferta de dobrar a recompensa vendo um anúncio.
   Estado vive em App.objetivos (persistido no save). Nada aqui é re-derivável
   de outra fonte, então é memória de jogo legítima.
   ==================================================================== */
const Objetivos={
  // bônus base (em reais) escalado por divisão — divisões de cima pagam mais
  escalaDiv(div){ return ({A:3, B:2.2, C:1.6, D:1.1})[div]||1.5; },

  // ---- PRINCIPAL: meta da diretoria conforme a divisão ----
  principalDe(div){
    const esc=this.escalaDiv(div);
    if(div==='A') return {id:'ficar_a', tipo:'principal',
      titulo:'Permanecer na Série A', desc:'Termine fora da zona de rebaixamento (Z-4).',
      premio:Math.round(6e6*esc), confOk:8, confFail:-14};
    if(div==='D') return {id:'subir_d', tipo:'principal',
      titulo:'Subir para a Série C', desc:'Avance no mata-mata e conquiste o acesso.',
      premio:Math.round(6e6*esc), confOk:12, confFail:-10};
    // B e C: subir é a meta; não cair é o piso
    const acima=({B:'Série A',C:'Série B'})[div];
    return {id:'subir_'+div.toLowerCase(), tipo:'principal',
      titulo:'Conquistar acesso à '+acima, desc:'Termine entre os primeiros e suba de divisão.',
      premio:Math.round(6e6*esc), confOk:12, confFail:-12};
  },

  // ---- SECUNDÁRIOS: catálogo. metaDe() dá o alvo; cada um sabe se progride. ----
  // progresso é acumulado em App.objetivos.sec[i].prog pelos eventos da rodada.
  CATALOGO:[
    {id:'vit_casa',  titulo:'Fortaleza em casa',  descF:m=>`Vença ${m} jogos como mandante.`,      meta:[3,4,5],   ev:'vitCasa'},
    {id:'gols_temp', titulo:'Ataque avassalador',  descF:m=>`Marque ${m} gols na temporada.`,        meta:[18,25,32],ev:'gols'},
    {id:'invicto',   titulo:'Invencível',          descF:m=>`Fique ${m} rodadas seguidas sem perder.`,meta:[4,5,6],  ev:'invicto', streak:true},
    {id:'clean',     titulo:'Muralha',             descF:m=>`Não sofra gols em ${m} jogos.`,          meta:[3,4,5],   ev:'clean'},
    {id:'vitorias',  titulo:'Máquina de vencer',   descF:m=>`Vença ${m} jogos na temporada.`,         meta:[8,11,14], ev:'vitoria'},
  ],

  // sorteia 3 secundários distintos, com dificuldade/prêmio escalados pela divisão
  sortearSecundarios(div){
    const esc=this.escalaDiv(div);
    const pool=[...this.CATALOGO];
    // embaralha
    for(let i=pool.length-1;i>0;i--){ const j=Math.floor(Math.random()*(i+1)); [pool[i],pool[j]]=[pool[j],pool[i]]; }
    return pool.slice(0,3).map(c=>{
      const nivel=Math.floor(Math.random()*c.meta.length);      // 0=fácil,1=médio,2=difícil
      const meta=c.meta[nivel];
      const premio=Math.round((0.8e6 + nivel*0.6e6)*esc);         // mais difícil paga mais
      return {id:c.id, ev:c.ev, streak:!!c.streak, titulo:c.titulo,
              desc:c.descF(meta), meta, prog:0, feito:false, premioBase:premio, adUsado:false};
    });
  },

  // (re)inicia os objetivos da temporada para a divisão atual
  novaTemporada(div){
    return { div, principal:this.principalDe(div), principalStatus:'aberto',
             sec:this.sortearSecundarios(div) };
  },
};

/* ====================================================================
   ESCALAÇÃO AUTOMÁTICA — atribuição ÓTIMA jogador × vaga (algoritmo húngaro)
   Antes: preenchia vaga por vaga na ordem da formação (GK → defesa → meio →
   ataque), pegando o melhor disponível pra CADA vaga. Resultado: um meia forte
   (MC 78, DC 72) ia pra zaga só porque a zaga era preenchida primeiro.
   Agora: escolhe os 11 de uma vez, maximizando a soma de
     nota(p,vaga) = overall na vaga − penalidade por jogar fora da posição natural
   (natural 0 · mesmo setor −2 · outro setor −10: improvisar só quando compensa muito).
   Usa Motor.overallEm (então o "Descansados", que pesa energia, continua valendo).
   ==================================================================== */
const Escalacao={
  PEN_TREINADA:2,
  PEN_IMPROVISADA:10,
  posNatural(p){ return p._posNat || Motor.melhorGeral(p).pos; },
  nota(p, pos, nat){
    const ov=Motor.overallEm(p,pos);
    if(pos===nat) return ov;
    const mesmoSetor=POS_SETOR[pos] && POS_SETOR[pos]===POS_SETOR[nat];
    return ov-(mesmoSetor?this.PEN_TREINADA:this.PEN_IMPROVISADA);
  },
  // jogadores[], slots[] → array alinhado com slots: {pos, p|null}
  // bonus(p) opcional soma à nota (ex.: preferir manter quem já é titular)
  atribuir(jogadores, slots, bonus){
    const n=slots.length; if(!n) return [];
    const nat=new Map(jogadores.map(p=>[p,this.posNatural(p)]));
    const m=Math.max(jogadores.length, n);          // colunas extras = vaga vazia
    const custo=slots.map(pos=>{ const row=new Array(m);
      for(let j=0;j<m;j++) row[j] = j<jogadores.length ? -(this.nota(jogadores[j],pos,nat.get(jogadores[j]))+(bonus?bonus(jogadores[j]):0)) : 1000;
      return row; });
    const col=this.hungaro(custo);
    return slots.map((pos,i)=>({pos, p: col[i]>=0 && col[i]<jogadores.length ? jogadores[col[i]] : null}));
  },
  // húngaro (min custo), matriz n×m com n ≤ m. Retorna, pra cada linha, a coluna atribuída.
  hungaro(a){
    const n=a.length, m=a[0].length, INF=1e18;
    const u=new Array(n+1).fill(0), v=new Array(m+1).fill(0), p=new Array(m+1).fill(0), way=new Array(m+1).fill(0);
    for(let i=1;i<=n;i++){
      p[0]=i; let j0=0; const minv=new Array(m+1).fill(INF), used=new Array(m+1).fill(false);
      do{
        used[j0]=true; const i0=p[j0]; let delta=INF, j1=0;
        for(let j=1;j<=m;j++) if(!used[j]){
          const cur=a[i0-1][j-1]-u[i0]-v[j];
          if(cur<minv[j]){ minv[j]=cur; way[j]=j0; }
          if(minv[j]<delta){ delta=minv[j]; j1=j; }
        }
        for(let j=0;j<=m;j++){ if(used[j]){ u[p[j]]+=delta; v[j]-=delta; } else minv[j]-=delta; }
        j0=j1;
      } while(p[j0]!==0);
      do{ const j1=way[j0]; p[j0]=p[j1]; j0=j1; } while(j0);
    }
    const res=new Array(n).fill(-1);
    for(let j=1;j<=m;j++) if(p[j]) res[p[j]-1]=j-1;
    return res;
  },
};

/* ====================================================================
   FORMA RECENTE (§6.1 item 5) — janelas deslizantes de 5 (FIFO), no save v9.
   - jogador: p._notas5  = 5 últimas notas (Match Rating) de partidas em que atuou
   - time:    t._notas5  = 5 últimas notas do time; nota do time na partida =
                           média das notas dos jogadores que atuaram (banco não conta)
              t._forma5  = 5 últimos resultados ('v'|'e'|'d'), mais antigo primeiro
   ==================================================================== */
const Forma={
  N:5,
  empurrar(obj,campo,val){
    const arr=Array.isArray(obj[campo])?obj[campo]:[];
    arr.push(val); while(arr.length>this.N) arr.shift();
    obj[campo]=arr; return arr;
  },
  registrarTime(t,notas,res){
    if(!t) return;
    if(notas&&notas.length){
      const m=notas.reduce((a,b)=>a+b,0)/notas.length;
      this.empurrar(t,'_notas5',Math.round(m*10)/10);
    }
    if(res) this.empurrar(t,'_forma5',res);
  },
  media(arr){ return (Array.isArray(arr)&&arr.length) ? arr.reduce((a,b)=>a+b,0)/arr.length : null; },
  // dados vindos do save são NÃO confiáveis: filtra, faz clamp e corta em 5
  sanearNotas(v){ return Array.isArray(v) ? v.map(Number).filter(n=>isFinite(n)).map(n=>Math.max(0,Math.min(10,n))).slice(-this.N) : []; },
  sanearResultados(v){ return Array.isArray(v) ? v.filter(r=>r==='v'||r==='e'||r==='d').slice(-this.N) : []; },
};

/* ====================================================================
   COLETIVA PÓS-JOGO (§6.1 item 1) — 3 perguntas de um repórter depois da
   partida do MEU time: (1) o jogo, (2) o elenco, (3) o clube. Cada resposta
   tem um perfil (Protetor, Direto, Técnico…) e um efeito VISÍVEL antes de
   escolher: moral (do elenco ou de um jogador) e cargo (confiança da diretoria).
   Respostas são trocas: agradar o vestiário custa diretoria e vice-versa, pra
   coletiva não virar fonte grátis de confiança. Pulável; desliga nas Configurações.
   ==================================================================== */
const Coletiva={
  REPORTERES:[['Kátia Moreira','Rádio Arquibancada'],['Bruno Tavares','TV Várzea'],['Lia Fontes','Portal Chuteira'],
    ['Otávio Reis','Jornal do Interior'],['Marta Lopes','Podcast Catimba'],['Caio Nunes','Rádio Geral AM']],
  pick(arr){ return arr[Math.floor(Math.random()*arr.length)]; },

  // contexto da partida → 3 perguntas com respostas. ctx vem do App (ver App.contextoColetiva)
  montar(ctx){
    const q=[this.perguntaJogo(ctx), this.perguntaElenco(ctx), this.perguntaClube(ctx)].filter(Boolean);
    return {reporter:this.pick(this.REPORTERES), perguntas:q};
  },
  perguntaJogo(c){
    const placar=`${c.meus}×${c.deles}`, adv=c.adv;
    if(c.resultado==='v'){
      const goleada=c.meus-c.deles>=3;
      return {tema:'O jogo', txt:this.pick(goleada
          ?[`Goleada de ${placar} sobre o ${adv}. O time encaixou de vez?`,`${placar}! Dá pra dizer que foi a melhor atuação da temporada?`]
          :[`Vitória por ${placar} sobre o ${adv}. O que decidiu?`,`${placar} contra o ${adv}. Foi mais mérito ou sorte?`]),
        respostas:[
          {perfil:'Protetor', txt:'Mérito total dos jogadores. Eles merecem cada elogio.', moral:+3, cargo:0},
          {perfil:'Direto', txt:'Ganhamos, mas ainda erramos demais. Não dá pra relaxar.', moral:-2, cargo:+2},
          {perfil:'Técnico', txt:'O plano funcionou: ocupamos bem os espaços e fomos eficientes.', moral:+1, cargo:+1},
        ]};
    }
    if(c.resultado==='e'){
      return {tema:'O jogo', txt:this.pick([`Empate em ${placar} com o ${adv}. Ficou bom?`,`${placar} com o ${adv}. Ponto ganho ou dois perdidos?`]),
        respostas:[
          {perfil:'Protetor', txt:'O grupo lutou até o fim. Ponto conquistado com suor.', moral:+2, cargo:-1},
          {perfil:'Direto', txt:'Era jogo pra vencer. Vou cobrar no vestiário.', moral:-3, cargo:+2},
          {perfil:'Técnico', txt:'Faltou capricho no último passe. Vamos ajustar na semana.', moral:0, cargo:+1},
        ]};
    }
    const vexame=c.deles-c.meus>=3;
    return {tema:'O jogo', txt:this.pick(vexame
        ?[`Derrota por ${placar} para o ${adv}. O que aconteceu?`,`${placar}… a torcida saiu revoltada. Tem explicação?`]
        :[`Derrota por ${placar} para o ${adv}. O que faltou?`,`${placar} contra o ${adv}. O time sentiu a pressão?`]),
      respostas:[
        {perfil:'Protetor', txt:'A responsabilidade é minha. O grupo fez o que pedi.', moral:+4, cargo:-2},
        {perfil:'Direto', txt:'Não aceito essa atuação. Vai ter mudança.', moral:-4, cargo:+2},
        {perfil:'Contido', txt:'Futebol tem dessas. Cabeça no próximo jogo.', moral:0, cargo:0},
      ]};
  },
  perguntaElenco(c){
    if(c.insatisfeito){
      const n=c.insatisfeito.nome;
      return {tema:'O elenco', alvo:c.insatisfeito.numero, txt:`${n} anda reclamando da falta de chances. Ele vai ter espaço?`,
        respostas:[
          {perfil:'Abraço', txt:`O ${n.split(' ')[0]} é importante. A chance dele vai chegar.`, moralAlvo:+10, cargo:-1},
          {perfil:'Firme', txt:'Aqui joga quem treina melhor. Serve pra todo mundo.', moralAlvo:-5, cargo:+1},
          {perfil:'Contido', txt:'Isso a gente resolve internamente.', moral:0, cargo:0},
        ]};
    }
    if(c.craque){
      const n=c.craque.nome, pn=n.split(' ')[0];
      return {tema:'O elenco', alvo:c.craque.numero, txt:this.pick([`${n} foi o destaque com nota ${c.craque.nota.toFixed(1)}. É o craque do time?`,`Todo mundo fala do ${n} hoje. Ele carrega o time?`]),
        respostas:[
          {perfil:'Elogio', txt:`O ${pn} é diferenciado. Merece todos os holofotes.`, moralAlvo:+8, cargo:0},
          {perfil:'Coletivo', txt:'Ninguém ganha sozinho. O destaque é do grupo.', moral:+1, cargo:0},
          {perfil:'Exigente', txt:`Pode render ainda mais. Vou cobrar o ${pn}.`, moralAlvo:-3, cargo:+1},
        ]};
    }
    return null;
  },
  perguntaClube(c){
    const pos=`${c.posicao}º`;
    if(c.zonaBoa){
      return {tema:'O clube', txt:this.pick([`O time está em ${pos}. Dá pra sonhar com a meta ("${c.meta}")?`,`${pos} na tabela. A torcida já fala em "${c.meta}". Promete?`]),
        respostas:[
          {perfil:'Ambicioso', txt:'Vamos brigar até o fim. Esse elenco tem condição.', moral:+3, cargo:-1},
          {perfil:'Pé no chão', txt:'Um jogo de cada vez. Ainda falta muito.', moral:0, cargo:+1},
          {perfil:'Humilde', txt:'Nosso objetivo é somar pontos, sem euforia.', moral:+1, cargo:0},
        ]};
    }
    return {tema:'O clube', txt:this.pick([`${pos} na tabela e a diretoria ${c.pressao?'está impaciente':'observa'}. Seu cargo está ameaçado?`,`O time está em ${pos}. O que você diz pro torcedor?`]),
      respostas:[
        {perfil:'Institucional', txt:'Tenho total apoio da diretoria e confio no planejamento.', moral:0, cargo:+1},
        {perfil:'Firme', txt:'Vou cobrar mais de todo mundo. Não aceito essa posição.', moral:-2, cargo:+2},
        {perfil:'Protetor', txt:'O elenco está do meu lado. Vamos virar isso juntos.', moral:+3, cargo:-1},
      ]};
  },
  // selos de efeito da resposta ("moral +3", "cargo −1")
  selos(r, nomeAlvo){
    const s=[]; const f=v=>(v>0?'+':'−')+Math.abs(v);
    if(r.moral) s.push({t:`moral ${f(r.moral)}`, bom:r.moral>0});
    if(r.moralAlvo) s.push({t:`${nomeAlvo||'jogador'} ${f(r.moralAlvo)}`, bom:r.moralAlvo>0});
    if(r.cargo) s.push({t:`cargo ${f(r.cargo)}`, bom:r.cargo>0});
    if(!s.length) s.push({t:'sem efeito', neutro:true});
    return s;
  },
};

/* ====================================================================
   ESTADUAL (§6.1 item 12) — pré-temporada opcional, mata-mata de 8 em jogo
   único (quartas → semi → final; empate = pênaltis). Participantes: clubes
   do MEU estado (4 mais fortes + os de força parecida com a minha); se faltar,
   completa com a região. Não gasta energia nem conta pra artilharia.
   PREMIAÇÃO POR FASE (§6.1 item 15): participação + cada fase avançada + título.
   ==================================================================== */
const Estadual={
  UF:{'Águia Branca':'ES','Alagoinhas':'BA','Altos':'PI','Anápolis':'GO','Aparecida de Goiânia':'GO','Aracaju':'SE','Araguaína':'TO','Arapiraca':'AL',
    'Araraquara':'SP','Londrina':'PR','Bonito':'PE','Ouvidor':'GO','Bagé':'RS','Balneário Camboriú':'SC','Bauru':'SP','Belém':'PA','Belo Horizonte':'MG','Betim':'MG','Blumenau':'SC','Boa Vista':'RR',
    'Bragança Paulista':'SP','Brasília':'DF','Brusque':'SC','Camaragibe':'PE','Campina Grande':'PB','Campinas':'SP','Campo Grande':'MS','Cariacica':'ES',
    'Caruaru':'PE','Cascavel':'PR','Catalão':'GO','Caxias do Sul':'RS','Ceilândia':'DF','Chapecó':'SC','Cianorte':'PR','Criciúma':'SC','Cuiabá':'MT',
    'Curitiba':'PR','Diadema':'SP','Erechim':'RS','Florianópolis':'SC','Fortaleza':'CE','Gama':'DF','Goiânia':'GO','Goiatuba':'GO','Governador Valadares':'MG',
    'Humaitá':'AM','Iguatu':'CE','Ijuí':'RS','Imperatriz':'MA','Inhumas':'GO','Itabaiana':'SE','Itajaí':'SC','Itu':'SP','Ivinhema':'MS','João Pessoa':'PB',
    'Joinville':'SC','Juazeiro':'BA','Lagarto':'SE','Limeira':'SP','Lucas do Rio Verde':'MT','Macapá':'AP','Maceió':'AL','Manaus':'AM','Marabá':'PA',
    'Maracanaú':'CE','Maricá':'RJ','Maringá':'PR','Mirassol':'SP','Natal':'RN','Nova Iguaçu':'RJ','Novo Horizonte':'SP','Palmeira dos Índios':'AL',
    'Parnaíba':'PI','Pato Branco':'PR','Pelotas':'RS','Piracicaba':'SP','Ponta Grossa':'PR','Porto Alegre':'RS','Porto Seguro':'BA','Porto Velho':'RO',
    'Pouso Alegre':'MG','Primavera do Leste':'MT','Recife':'PE','Riachão do Jacuípe':'BA','Ribeirão Preto':'SP','Rio Branco':'AC','Rio Claro':'SP',
    'Rio de Janeiro':'RJ','Rondonópolis':'MT','Salvador':'BA','Santos':'SP','São Bernardo':'SP','São João del-Rei':'MG','São José':'RS',
    'São José dos Pinhais':'PR','São Luís':'MA','São Paulo':'SP','Saquarema':'RJ','Serra Branca':'PB','Sorocaba':'SP','Sousa':'PB','Taguatinga':'DF',
    'Teresina':'PI','Tocantinópolis':'TO','Tombos':'MG','Uberlândia':'MG','Várzea Grande':'MT','Vila Velha':'ES','Vitória':'ES','Volta Redonda':'RJ'},
  NOME:{SP:'Paulista',RJ:'Carioca',MG:'Mineiro',RS:'Gaúcho',PR:'Paranaense',SC:'Catarinense',BA:'Baiano',PE:'Pernambucano',CE:'Cearense',GO:'Goiano',
    PA:'Paraense',AM:'Amazonense',ES:'Capixaba',DF:'Brasiliense',MT:'Mato-Grossense',MS:'Sul-Mato-Grossense',PB:'Paraibano',RN:'Potiguar',AL:'Alagoano',
    SE:'Sergipano',PI:'Piauiense',MA:'Maranhense',TO:'Tocantinense',RO:'Rondoniense',AC:'Acreano',AP:'Amapaense',RR:'Roraimense'},
  REGIAO:{AM:'N',PA:'N',RR:'N',AP:'N',RO:'N',AC:'N',TO:'N',MA:'NE',PI:'NE',CE:'NE',RN:'NE',PB:'NE',PE:'NE',AL:'NE',SE:'NE',BA:'NE',
    GO:'CO',DF:'CO',MT:'CO',MS:'CO',SP:'SE',RJ:'SE',MG:'SE',ES:'SE',PR:'S',SC:'S',RS:'S'},
  // prêmio base por divisão do MEU clube; fase avançada paga múltiplos disso
  BASE:{A:1e6,B:5e5,C:3e5,D:2e5},
  PREMIO:{participacao:1, semi:1, final:2, titulo:4},
  FASES:['Quartas de final','Semifinal','Final'],
  ufDe(t){ return (t&&this.UF[t.cidade])||null; },
};

/* ====================================================================
   TUTORIAL / PRIMEIRA SESSÃO (D1)
   Boas-vindas do presidente → tour guiado na Escalação → primeira partida →
   dica na Competições. Estado por APARELHO (localStorage), não por save: é
   onboarding do jogador, não da carreira. Valores: null | 'jogo1' | 'feito'.
   Sempre pulável; "Rever tutorial" fica nas Configurações.
   ==================================================================== */
const Tutorial={
  CHAVE:'catimba_tutorial_v1',
  _passos:null, _i:0, _alvo:null, _onFim:null,

  estado(){ try{ return localStorage.getItem(this.CHAVE); }catch(e){ return null; } },
  marcar(v){ try{ if(v==null) localStorage.removeItem(this.CHAVE); else localStorage.setItem(this.CHAVE,v); }catch(e){} },
  feito(){ return this.estado()==='feito'; },

  // ---------- ganchos chamados pelo jogo ----------
  aoComecarCarreira(){ if(!this.feito()) this.boasVindas(); },
  aoIniciarPartida(){
    if(this.estado()!=='jogo1') return;
    this.toast('⚽ Partida ao vivo! Acompanhe os lances ou use <b>Pular ⏩</b> para ir direto ao resultado.');
  },
  aoFecharRodada(){
    if(this.estado()!=='jogo1') return;
    this.marcar('feito');
    this.tour([
      {alvo:'#tabs [data-tab="competicoes"], #bottomBar [data-tab="competicoes"]', titulo:'Primeira rodada no bolso',
       txt:'Em <b>Competições</b> ficam a tabela e, na aba <b>📊 Estatísticas</b>, a artilharia e os <b>objetivos da temporada</b>. Cada objetivo cumprido paga prêmio em dinheiro.',
       botao:'Ver objetivos', antes:null},
      {alvo:'[data-tut="objetivos"]', titulo:'Seus objetivos',
       txt:'A meta principal é o que a diretoria cobra. As secundárias são bônus. Daqui pra frente é com você, treinador!',
       botao:'Bora!', antes:()=>{ App.cmpAba='stats'; App.renderCompeticoes(); App.showTab('competicoes'); }},
    ], ()=>this.toast('Tutorial concluído. Dá pra rever quando quiser em <b>⚙️ Configurações</b>.'));
  },
  rever(){
    this.marcar(null);
    const f=document.getElementById('flkModal'); if(f) f.remove();
    if(!App.teams.length) return;
    App.showTab('escala'); this.boasVindas();
  },

  // ---------- boas-vindas do presidente ----------
  boasVindas(){
    const t=App.teams[App.myTeam]; if(!t) return;
    const obj=App.garantirObjetivos(), P=obj&&obj.principal;
    const nomeDiv='Série '+App.divisao;
    const corpo=App.cartaoDecisao({classe:'tut-bv',
      topo:{escudo:App.escudoHTML(t,48), nome:App.esc(t.nome), sub:`${nomeDiv} · Temporada ${App.temporada}`},
      fala:'🤵 “Seja bem-vindo, professor. O clube é pequeno, mas o torcedor é apaixonado. Conto com você.”',
      destaque:P?{rotulo:'Meta da diretoria', titulo:App.esc(P.titulo), desc:App.esc(P.desc)}:null,
      kpis:[{rotulo:'Caixa', valor:App.fmtReais(t.saldo||0)},
            {rotulo:'Confiança', valor:`${App.confianca==null?App.CONF_INICIAL:App.confianca}/100`}],
    });
    App.modalFLK({titulo:'Novo treinador no comando', corpoHTML:corpo,
      botoes:[
        {txt:'Já sei jogar', tipo:'sm', onClick:()=>{ this.marcar('feito'); }},
        {txt:'Me mostra como funciona ▸', tipo:'primary', onClick:()=>{ setTimeout(()=>this.tourEscalacao(),0); }},
      ]});
  },

  tourEscalacao(){
    App.showTab('escala');
    this.tour([
      {alvo:'.fm-campo', titulo:'Seu time titular',
       txt:'Já escalei os 11 melhores pra você. Toque num jogador e depois em outro para trocar (no computador também dá pra arrastar). A borda do número mostra se ele joga na posição <b>natural</b>, <b>treinada</b> ou <b>improvisada</b>.'},
      {alvo:'.fm-elenco', titulo:'Elenco',
       txt:'Todo o plantel: <b>T</b> é titular, <b>R</b> é reserva, e a <b>nota</b> é a média das 5 últimas partidas. De olho na energia! Clique no nome para ver a ficha.'},
      {alvo:'.fm-form-card', titulo:'Formação',
       txt:'Escolha o esquema tático. <b>⚡ Auto</b> monta o melhor time na formação, <b>★ 11 melhores</b> testa todas e <b>🔋 Descansados</b> prioriza quem está inteiro.'},
      {alvo:'.fm-cargo', titulo:'A diretoria está de olho',
       txt:'Vitórias aumentam a confiança; derrotas derrubam. Se ela cair até a linha vermelha, você é demitido.'},
      {alvo:'.fm-adv', titulo:'Hora do jogo',
       txt:'Aqui está o próximo adversário. Tudo pronto? Clique em <b>Jogar</b> para disputar a primeira rodada.', botao:'Entendi'},
    ], ()=>this.marcar('jogo1'));
  },

  // ---------- motor de coach-marks ----------
  tour(passos,onFim){ this._passos=passos; this._i=0; this._onFim=onFim||null; this.mostrarPasso(); },
  mostrarPasso(){
    const p=this._passos&&this._passos[this._i];
    if(!p){ this.fechar(); const f=this._onFim; this._onFim=null; if(f) f(); return; }
    if(p.antes) p.antes();
    const alvo=[...document.querySelectorAll(p.alvo)].find(e=>e.offsetParent);
    if(!alvo){ this._i++; return this.mostrarPasso(); }   // alvo sumiu: pula o passo
    this._alvo=alvo;
    alvo.scrollIntoView({block:'center', behavior:'instant'});
    let ov=document.getElementById('tutOverlay');
    if(!ov){ ov=document.createElement('div'); ov.id='tutOverlay'; document.body.appendChild(ov); }
    const ult=this._i===this._passos.length-1;
    ov.innerHTML=`<div class="tut-block"></div><div class="tut-spot"></div>
      <div class="tut-bubble" role="dialog" aria-live="polite">
        <div class="tut-step">${this._i+1}/${this._passos.length}</div>
        <div class="tut-h">${p.titulo}</div>
        <div class="tut-txt">${p.txt}</div>
        <div class="tut-foot">
          <button class="tut-skip" data-tut-skip>Pular tutorial</button>
          <button class="btn primary sm" data-tut-next>${p.botao||(ult?'Fechar':'Próximo ▸')}</button>
        </div>
      </div>`;
    ov.querySelector('[data-tut-next]').onclick=()=>{ this._i++; this.mostrarPasso(); };
    ov.querySelector('[data-tut-skip]').onclick=()=>{ this.marcar('feito'); this._onFim=null; this.fechar(); };
    this.posicionar();
    if(!this._onResize){ this._onResize=()=>this.posicionar(); window.addEventListener('resize',this._onResize); window.addEventListener('scroll',this._onResize,true); }
  },
  posicionar(){
    const ov=document.getElementById('tutOverlay'); if(!ov||!this._alvo) return;
    const r=this._alvo.getBoundingClientRect(), pad=6;
    const spot=ov.querySelector('.tut-spot'), b=ov.querySelector('.tut-bubble');
    Object.assign(spot.style,{left:(r.left-pad)+'px', top:(r.top-pad)+'px', width:(r.width+pad*2)+'px', height:(r.height+pad*2)+'px'});
    const vw=window.innerWidth, vh=window.innerHeight, bw=Math.min(340, vw-32);
    b.style.width=bw+'px';
    const bh=b.offsetHeight;
    let top = (r.bottom+14+bh<vh) ? r.bottom+14 : (r.top-14-bh>0 ? r.top-14-bh : Math.max(16, vh-bh-16));
    let left=Math.max(16, Math.min(r.left+r.width/2-bw/2, vw-bw-16));
    b.style.top=top+'px'; b.style.left=left+'px';
  },
  fechar(){
    const ov=document.getElementById('tutOverlay'); if(ov) ov.remove();
    this._alvo=null; this._passos=null;
    if(this._onResize){ window.removeEventListener('resize',this._onResize); window.removeEventListener('scroll',this._onResize,true); this._onResize=null; }
  },
  toast(html){
    let t=document.getElementById('tutToast');
    if(!t){ t=document.createElement('div'); t.id='tutToast'; document.body.appendChild(t); }
    t.innerHTML=`<span>${html}</span><button aria-label="Fechar">✕</button>`;
    t.classList.add('on');
    const fechar=()=>t.classList.remove('on');
    t.querySelector('button').onclick=fechar;
    clearTimeout(this._toastT); this._toastT=setTimeout(fechar,7000);
  },
};

/* ==================================================================== */
const App={
  provider:null, teams:[], fixtures:[], rodada:0, dia:1, stats:[], temporada:1,
  resultados:[], myTeam:0, squadView:0,
  // por-time: esquema, estilo, marcacao, escalação manual (array de players)
  cfg:[], benchSel:null,
  // estado da tabela de elenco (ordenação + filtros)
  elencoSort:{col:'forca', dir:-1}, elencoFiltro:{setor:'', pais:''}, roleAberta:null,

  // credenciais padrão (conexão automática ao abrir)
  SUP_URL:'https://leysofvftpgocigqqgzi.supabase.co',
  SUP_KEY:'sb_publishable_i5CqcTOw2U9amGelpwcuxg_d-nYXdxu',

  // versionamento de save (Fase 1 — SaveSchema). Bump SCHEMA_VERSION quando o
  // formato do snapshot mudar de forma incompatível.
  SCHEMA_VERSION:14,  // v9: forma recente · v10: assistências · v11: idade que avança + garotos da base gerados · v12: save enxuto (só atributos que mudaram) · v13: campo reservado pra cosméticos (itensUsuario) · v14: salário salvo + economia por força
  GAME_VERSION:'0.9.0',

  /* ---------- OPÇÕES / CONFIGURAÇÕES (Bloco B) ---------- */
  // preferências do jogador, persistidas no save. adFree é CACHE de UI — a
  // verdade vem do servidor (Bloco C). Nunca confiar nele para liberar nada
  // sensível; serve só para esconder os anúncios rápido no cliente.
  OPCOES_PADRAO:{ velocidade:1, autoSaveRodadas:3, adFree:false, coletiva:true, recado:true },
  VELOCIDADES:[0.5, 1, 2, 3],
  garantirOpcoes(){
    if(!this.opcoes || typeof this.opcoes!=='object') this.opcoes={...this.OPCOES_PADRAO};
    // preenche chaves ausentes (retrocompat com saves antigos)
    for(const k in this.OPCOES_PADRAO) if(this.opcoes[k]==null) this.opcoes[k]=this.OPCOES_PADRAO[k];
    return this.opcoes;
  },
  // ms por minuto de jogo, aplicando a velocidade escolhida (base 667ms = ~30s/tempo)
  msPorMinuto(){ const v=this.garantirOpcoes().velocidade||1; return Math.max(80, Math.round(667/v)); },
  // o jogador removeu anúncios? (cache local; servidor confirma no Bloco C)
  semAnuncios(){ return !!this.garantirOpcoes().adFree; },

  /* ===================== BLOCO C — cliente das Edge Functions =====================
     A fronteira estreita da Via 1: só a POSSE do remove-ads (C2) e o SCORE do
     ranking (C3) passam pelo servidor. Tudo com o JWT da sessão do usuário. */
  FUNCS_URL(){ return this.SUP_URL.replace('.supabase.co','.functions.supabase.co'); },
  async _tokenSessao(){
    try{ const {data}=await this.sb.auth.getSession(); return data?.session?.access_token||null; }
    catch(e){ return null; }
  },
  async chamarFuncao(nome, metodo, corpo){
    // convidado não tem servidor: sem JWT, nada de posse verificada nem ranking.
    if(this.convidado) return {ok:false, offline:true};
    const token=await this._tokenSessao();
    if(!token) return {ok:false, offline:true};
    try{
      const r=await fetch(`${this.SUP_URL}/functions/v1/${nome}`, {
        method:metodo,
        headers:{ 'Authorization':`Bearer ${token}`, 'apikey':this.SUP_KEY,
                  ...(corpo?{'Content-Type':'application/json'}:{}) },
        ...(corpo?{body:JSON.stringify(corpo)}:{})
      });
      const data=await r.json().catch(()=>({}));
      return {ok:r.ok, status:r.status, data};
    }catch(e){ return {ok:false, erro:e.message}; }
  },

  /* ---------- C2: posse do remove-ads (a VERDADE mora no servidor) ---------- */
  // hidrata App.opcoes.adFree a partir do servidor no boot. O save local é só cache.
  async hidratarEntitlement(){
    const r=await this.chamarFuncao('entitlement','GET');
    if(r.ok && r.data){
      const o=this.garantirOpcoes();
      o.adFree=!!r.data.ad_free;   // servidor manda; forjar adFree no cliente não sobrevive a isto
    }
  },
  // registra a compra no servidor (hoje o backend é stub até o SDK da loja entrar).
  async registrarCompraRemoveAds(source, purchaseRef){
    const r=await this.chamarFuncao('entitlement','POST', {source:source||'web', purchase_ref:purchaseRef||null});
    if(r.ok && r.data && r.data.ad_free){ this.garantirOpcoes().adFree=true; return {ok:true}; }
    return {ok:false, offline:r.offline, motivo:(r.data&&r.data.error)||r.erro||'falha'};
  },

  /* ---------- C3: submissão do score do treinador ---------- */
  // contadores leves de carreira (persistidos no snapshot). Insumo do ranking.
  garantirCarreira(){
    if(!this.carreira || typeof this.carreira!=='object') this.carreira={titulos:0, acessos:0};
    if(this.carreira.titulos==null) this.carreira.titulos=0;
    if(this.carreira.acessos==null) this.carreira.acessos=0;
    return this.carreira;
  },
  // carreira NOVA (slot vazio): zera tudo que é da carreira e não do aparelho.
  // Sem isto, começar uma 2ª carreira na mesma sessão herdava temporada, títulos/
  // acessos (inflando o score do ranking), histórico, leilões, propostas e extrato.
  // NÃO roda na demissão (lá a carreira continua, só muda o clube).
  // Opções (velocidade, som…) são preferência do jogador e ficam.
  zerarCarreira(){
    this.temporada=1; this.rodada=0; this.dia=1;
    this.carreira=null; this.garantirCarreira();
    this.histClube=[]; this.objetivos=null;
    this.leiloes=[]; this.ofertasRecebidas=[];
    this.extrato=[]; this.ultimoMesPago=0; this.emprestimo=null;
    this.histConf=[]; this.ultimato=null; this._reuniaoFeita=false; this.demitido=false;
    this.confianca=this.CONF_INICIAL; this.torcida=this.TORCIDA_NEUTRA;
    this.estadual=null; this.itensUsuario=null; this.bonus=null; this._saveCreatedAt=null;
  },

  /* ---------- Cosméticos: campo RESERVADO no save (v13) ----------
     Bloco B deixou anotado: cosméticos (importar logo do clube, temas, kits,
     placas) ficam pra depois do lançamento, mas o save já reserva o lugar pra
     não travar essa porta. Regra pensada pra quando entrar:
       - POSSE de item pago mora no SERVIDOR (como o remove-ads, tabela
         entitlement) — nunca confiada ao save;
       - o save guarda só o que está EQUIPADO nesta carreira (ex.: o logo do
         clube desta carreira) e itens grátis/ganhos jogando.
     Formato: {v:1, itens:[{id,tipo,origem,em}], equipados:{tipo:id}}. */
  ITENS_TIPOS:['escudo','tema','kit','placa'],
  garantirItensUsuario(){
    if(!this.itensUsuario || typeof this.itensUsuario!=='object') this.itensUsuario={v:1, itens:[], equipados:{}};
    return this.itensUsuario;
  },
  // dado do save NÃO é confiável: só tipos conhecidos, ids curtos, no máx. 200 itens,
  // e só fica equipado o que existe na lista
  sanearItensUsuario(v){
    const ok={v:1, itens:[], equipados:{}};
    if(!v || typeof v!=='object') return ok;
    const txt=(x,n)=>String(x==null?'':x).replace(/[^\w\-.:]/g,'').slice(0,n);
    const vistos=new Set();
    (Array.isArray(v.itens)?v.itens:[]).slice(0,200).forEach(it=>{
      if(!it || typeof it!=='object') return;
      const id=txt(it.id,40), tipo=String(it.tipo||'');
      if(!id || !this.ITENS_TIPOS.includes(tipo) || vistos.has(id)) return;
      vistos.add(id);
      ok.itens.push({id, tipo, origem:it.origem==='compra'?'compra':'jogo', em:txt(it.em,30)});
    });
    const eq=(v.equipados&&typeof v.equipados==='object')?v.equipados:{};
    this.ITENS_TIPOS.forEach(tp=>{ const id=txt(eq[tp],40); if(id && ok.itens.some(i=>i.id===id && i.tipo===tp)) ok.equipados[tp]=id; });
    return ok;
  },
  // score do treinador: pesos simples e explicáveis (o servidor só checa plausibilidade).
  scoreTreinador(){
    const c=this.garantirCarreira();
    const ordemDiv={D:0,C:1,B:2,A:3};
    const melhorDiv=(this.histClube||[]).reduce((m,h)=>{
      return (ordemDiv[h.divisao]??0)>(ordemDiv[m]??0)?h.divisao:m;
    }, this.divisao||'D');
    const bonusDiv=(ordemDiv[melhorDiv]||0)*500;   // chegar mais alto vale pontos
    return { score: c.titulos*1000 + c.acessos*400 + ((this.temporada||1)-1)*100 + bonusDiv,
             titulos:c.titulos, acessos:c.acessos, temporadas:(this.temporada||1),
             melhor_divisao:melhorDiv };
  },
  nomeTreinador(){
    if(this.convidado) return 'Convidado';
    const email=Menu?.user?.email||'';
    return email ? email.split('@')[0].slice(0,40) : 'Treinador';
  },
  async submeterRanking(){
    const s=this.scoreTreinador();
    const r=await this.chamarFuncao('ranking-submit','POST', {
      ...s, treinador:this.nomeTreinador(),
      assinado: this._saveAssinado!==false   // C1→C3: save não-assinado vira selo de suspeito
    });
    return r.ok ? {ok:true, suspeito:r.data?.suspeito, motivo:r.data?.motivo} : {ok:false, offline:r.offline};
  },
  // lê a tabela pública do ranking (leitura direta, sem função)
  async lerRanking(limite){
    try{
      const {data,error}=await this.sb.from('ranking')
        .select('treinador,score,titulos,acessos,temporadas,melhor_divisao,suspeito,motivo_suspeita')
        .order('score',{ascending:false}).limit(limite||50);
      if(error) throw error;
      return data||[];
    }catch(e){ return null; }
  },

  sb:null,              // client Supabase compartilhado (auth + saves)
  slotAtual:null,       // slot de save em uso ('1'|'2'|'3')
  userId:null,          // uuid do usuário logado (null = convidado)
  convidado:false,

  async boot(){
    // client único para auth e saves
    try{
      if(!window.supabase) throw new Error('supabase-js não carregou');
      this.sb=window.supabase.createClient(this.SUP_URL,this.SUP_KEY);
    }catch(e){
      document.getElementById('preBody').innerHTML=
        `<div class="pre-card"><div class="pre-title">Erro de conexão</div>
         <div class="pre-hint">${e.message}</div></div>`;
      return;
    }
    this.renderShell();
    await Menu.iniciar();   // login → menu → slot → jogo
    // C2: a posse do remove-ads vem do SERVIDOR (o save local é só cache).
    // Roda depois do menu para já ter a sessão; silencioso se offline/convidado.
    this.hidratarEntitlement().catch(()=>{});
  },


  async novaTemporada(divisoes){
    // AGORA carrega TODAS as divisões (A/B/C/D) com elencos reais, para o pipeline
    // de acesso/rebaixamento funcionar de verdade (times trocam de série na virada).
    const pedido = divisoes || this.divisoesCarregadas || ['A','B','C','D'];
    const teams=await this.provider.getTeams(pedido);
    this.divisoesCarregadas=pedido;
    this.teams=teams;
    // Fase 2B: tira a "foto" inicial (âncora de potencial) e calcula valor vivo inicial
    teams.forEach(t=>t.players.forEach(p=>{ Evolucao.inicializar(p); p.salario=this.salarioMercado(p); }));   // salário pela força (o do banco era igual em todas as séries); o save sobrescreve com o contratado
    this.tickMercado();
    this.myTeam=0; this.squadView=0;
    this.cfg=teams.map((t,i)=>this.cfgInicial(t));
    this.temporada=this.temporada||1;
    this.outrasLigas=null;   // legado da simulação abstrata: não é mais usado
    // monta a competição de CADA divisão (a do usuário + as outras, todas reais)
    this.montarTemporada();
    const pb=document.getElementById('provBadge');
    if(pb){ pb.textContent=this.provider.label;
      pb.className='prov-badge '+(this.provider.label==='SUPABASE'?'prov-sup':'prov-mock'); }
  },

  // índices (globais em this.teams) dos clubes de uma divisão
  indicesDaDivisao(div){
    const out=[]; this.teams.forEach((t,i)=>{ if(t.divisao===div) out.push(i); }); return out;
  },
  forcaBaseTime(ti){ return Motor.forcaOnze(Motor.escalarAuto(this.teams[ti],'4-3-3'),null)||0; },

  // monta a liga de UMA divisão: grupos+fixtures (D) ou pontos corridos (A/B/C).
  // 'espelho' liga os campos usados pelo motor ao vivo quando é a divisão do usuário.
  montarLigaDivisao(div){
    const idxs=this.indicesDaDivisao(div);
    const fmt=Competicao.formatoDe(div);
    const liga={div, formato:fmt, indices:idxs, rodada:0,
      grupos:null, fase:'pontos', mataMata:null, fixtures:[],
      stats:idxs.map(i=>({i,pts:0,j:0,v:0,e:0,d:0,gp:0,gc:0}))};
    if(fmt.tipo==='grupos' && idxs.length>=fmt.nGrupos*2){
      const emb=[...idxs].sort(()=>Math.random()-0.5);
      liga.grupos=Competicao.montarGrupos(emb, fmt.nGrupos, i=>this.forcaBaseTime(i));
      liga.fase='grupos'; liga.mataMata=null;
      liga.fixtures=Competicao.fixturesGrupos(liga.grupos);
    } else {
      liga.grupos=null; liga.fase='pontos'; liga.mataMata=null;
      // pontos corridos entre os índices REAIS da divisão (ida e volta)
      liga.fixtures=Competicao.roundRobinIdx(idxs);
    }
    return liga;
  },

  // (re)monta a temporada inteira: uma liga por divisão presente
  montarTemporada(){
    const divs=[...new Set(this.teams.map(t=>t.divisao))].sort();
    this.ligas={};
    divs.forEach(d=>{ this.ligas[d]=this.montarLigaDivisao(d); });
    // a divisão do usuário é a "competição ativa" espelhada nos campos legados
    this.divisao=this.teams[this.myTeam]?.divisao||divs[0];
    this.formato=Competicao.formatoDe(this.divisao);
    this.sincronizarLigaAtiva();
    // filtro de competições volta pra série/grupo do time (abre "em casa")
    this.cmpSerie=this.divisao; this.cmpGrupoD=null; this.cmpVerKO=false;
    this.arenaSerie=this.divisao; this.arenaGrupoD=null;
    this.rodada=0; this.dia=1; this.resultados=[];
  },

  // grava de volta na liga da divisão do usuário o que o motor ao vivo mudou
  // (fase/grupos/mataMata/fixtures/rodada) — mantém this.ligas coerente
  espelharParaLiga(){
    const liga=this._ligaAtiva; if(!liga) return;
    liga.grupos=this.grupos; liga.fase=this.fase; liga.mataMata=this.mataMata;
    liga.fixtures=this.fixtures; liga.rodada=this.rodada;
  },
  // espelha a liga da divisão do usuário nos campos que o motor ao vivo usa
  sincronizarLigaAtiva(){
    const liga=this.ligas[this.divisao]; if(!liga) return;
    this._ligaAtiva=liga;
    this.grupos=liga.grupos; this.fase=liga.fase; this.mataMata=liga.mataMata;
    this.fixtures=liga.fixtures;
    // stats: o motor ao vivo indexa por índice GLOBAL do time (this.stats[h]).
    // Mantemos um array esparso do tamanho de this.teams, apontando p/ a linha de cada liga.
    this.stats=this.teams.map((t,i)=>({i,pts:0,j:0,v:0,e:0,d:0,gp:0,gc:0}));
    Object.values(this.ligas).forEach(lg=>{
      lg.stats.forEach(s=>{ this.stats[s.i]=s; });   // mesma referência: atualizar 1 atualiza os 2
    });
  },
  // troca a liga ativa para a divisão do myTeam ATUAL, SEM re-sortear as ligas já montadas.
  // (usado quando o clube é escolhido depois da temporada já estar montada com myTeam=0)
  sincronizarDivisaoAtiva(){
    this.divisao=this.teams[this.myTeam]?.divisao||this.divisao;
    this.formato=Competicao.formatoDe(this.divisao);
    this.sincronizarLigaAtiva();
    this.rodada=0; this.dia=1; this.resultados=[];
    // filtro de competições (aba própria) volta pra série/grupo do time
    this.cmpSerie=this.divisao; this.cmpGrupoD=null; this.cmpVerKO=false;
    this.arenaSerie=this.divisao; this.arenaGrupoD=null;
  },

  // cfg inicial: escala o melhor 11 nas melhores posições (4-3-3 base)
  cfgInicial(t){
    const formacao='4-3-3';
    const posEscala={}, roleEscala={};
    const slots=LINHAS_FM[formacao].flat();
    const usados=new Set();
    // titulares: atribuição ótima jogador × vaga (ver Escalacao)
    Escalacao.atribuir([...t.players], slots).forEach(({pos,p})=>{
      if(p){ posEscala[p.numero]=pos; roleEscala[p.numero]=ROLES_POS[pos][0]; usados.add(p.numero); } });
    // banco: próximos 12 melhores (por força), o resto fica FORA
    const resto=t.players.filter(p=>!usados.has(p.numero)).sort((a,b)=>b.forca-a.forca);
    resto.forEach((p,idx)=>{ posEscala[p.numero]= idx<12 ? 'BANCO' : 'FORA'; });
    return {formacao, estilo:'normal', marcacao:'leve', posEscala, roleEscala};
  },

  // jogador indisponível para a próxima partida (lesão ou suspensão)
  indisponivel(p){ return !!(p.lesionado || p.suspenso>0); },
  motivoIndisp(p){
    if(p.lesionado) return `🩹 Lesionado (${p.lesionado}d)`;
    if(p.suspenso>0) return `🟥 Suspenso (${p.suspenso} jogo${p.suspenso>1?'s':''}${p._motivoSusp?' · '+p._motivoSusp:''})`;
    return '';
  },

  // jogadores escalados (titulares: não-banco, não-fora, disponíveis)
  onzeDe(i){
    const t=this.teams[i], c=this.cfg[i];
    return t.players.filter(p=>{
      const ps=c.posEscala[p.numero];
      return ps && ps!=='BANCO' && ps!=='FORA' && !this.indisponivel(p);
    });
  },

  // reservas no banco (máx 12)
  bancoDe(i){
    const t=this.teams[i], c=this.cfg[i];
    return t.players.filter(p=>c.posEscala[p.numero]==='BANCO' && !this.indisponivel(p));
  },

  // true se os jogadores do time têm atributos FM (vieram do Supabase)
  usaFM(i){ return this.teams[i]?.players?.some(p=>p.attrs); },

  // posições (FM) dos jogadores escalados, na mesma ordem de onzeDe
  slotsDe(i){
    const c=this.cfg[i];
    return this.onzeDe(i).map(p=>c.posEscala[p.numero]);
  },

  // roles dos jogadores escalados, na mesma ordem de onzeDe
  rolesDe(i){
    const c=this.cfg[i];
    return this.onzeDe(i).map(p=>c.roleEscala[p.numero]||'');
  },

  // posição escalada de um jogador (posição FM, BANCO ou FORA)
  posDe(i, num){ return this.cfg[i].posEscala[num]||'FORA'; },
  roleDe(i, num){ return this.cfg[i].roleEscala[num]||''; },

  // aplica uma formação: mantém titulares que encaixam, realoca por melhor overall
  // aplica uma formação: remaneja o time na formação nova PREFERINDO manter quem
  // já é titular (bônus), mas pode puxar do banco quem é da posição (ex.: um ala
  // de verdade no 3-5-2) em vez de improvisar um meia de ala. Atribuição ótima.
  BONUS_TITULAR:2,
  aplicarFormacao(i, formacao){
    const c=this.cfg[i];
    const slots=LINHAS_FM[formacao].flat();
    const titAtuais=this.onzeDe(i), eraTitular=new Set(titAtuais.map(p=>p.numero));
    const cand=[...titAtuais, ...this.bancoDe(i)];
    const usados=new Set();
    const novo={...c.posEscala};
    Escalacao.atribuir(cand, slots, p=>eraTitular.has(p.numero)?this.BONUS_TITULAR:0).forEach(({pos,p})=>{ if(!p) return;
      novo[p.numero]=pos;
      if(!ROLES_POS[pos].includes(c.roleEscala[p.numero])) c.roleEscala[p.numero]=ROLES_POS[pos][0];
      usados.add(p.numero); });
    // quem era titular e sobrou vai pro banco
    titAtuais.forEach(p=>{ if(!usados.has(p.numero)) novo[p.numero]='BANCO'; });
    c.posEscala=novo; c.formacao=formacao;
    // reforça limite de 12 no banco
    this.reforcarBanco(i);
  },

  // escalação da IA pro próximo jogo: só refaz se o onze atual está incompleto,
  // tem alguém indisponível ou cansado demais — senão mantém (evita custo à toa)
  escalarIA(i){
    const t=this.teams[i], c=this.cfg[i];
    const vagas=(LINHAS_FM[c.formacao]||[]).flat().length||11;
    const onze=t.players.filter(p=>{ const ps=c.posEscala[p.numero]; return ps && ps!=='BANCO' && ps!=='FORA'; });
    const ruim=onze.length<vagas || onze.some(p=>this.indisponivel(p) || (p.energia||0)<60);
    if(!ruim) return false;
    // cansado (<60) só joga se não houver outro disponível: a IA também poupa
    const disp=t.players.filter(p=>!this.indisponivel(p));
    const descansados=disp.filter(p=>(p.energia||0)>=60);
    if(descansados.length>=vagas) t.players.forEach(p=>{ if((p.energia||0)<60) p._poupar=true; });
    const ind=this.indisponivel; this.indisponivel=(p)=>ind.call(this,p)||!!p._poupar;
    try{ this.escalarMelhor(i); } finally { this.indisponivel=ind; t.players.forEach(p=>{ delete p._poupar; }); }
    return true;
  },
  // garante no máx 12 no banco (excedente vai pra FORA, pelos de menor força)
  reforcarBanco(i){
    const c=this.cfg[i], t=this.teams[i];
    const banco=t.players.filter(p=>c.posEscala[p.numero]==='BANCO')
      .sort((a,b)=>b.forca-a.forca);
    banco.forEach((p,idx)=>{ if(idx>=12) c.posEscala[p.numero]='FORA'; });
  },

  liveState:null,

  // prepara a rodada: cada jogo mantém estado VIVO (energia decai durante a partida)
  prepararRodada(){
    const jogos=this.fixtures[this.rodada];
    // 🐞 (05/10/2026) a IA re-escala ANTES de cada jogo: a escalação dela era montada
    // uma vez (cfgInicial) e nunca refeita — cada lesão/suspensão virava um buraco que
    // ninguém do banco cobria, e o time da IA ia a campo com 9, 7, 4 jogadores (e com
    // posições desalinhadas). O clube mais fraco da Série A na mão do jogador era
    // campeão com 100 pontos. O meu time segue com a escalação que eu montei.
    jogos.forEach(([h,a])=>[h,a].forEach(i=>{ if(i!==this.myTeam && this.teams[i] && this.cfg[i]) this.escalarIA(i); }));
    const sims=jogos.map(([h,a])=>{
      const oh=this.onzeDe(h), oa=this.onzeDe(a);
      const rolesH=this.rolesDe(h), rolesA=this.rolesDe(a);
      const slotsH=this.slotsDe(h), slotsA=this.slotsDe(a);
      // clona os jogadores em campo, guardando posição e role de cada um
      const campoH=oh.map((p,idx)=>({ref:p, forca:p.forca, energia:p.energia, posicao:slotsH[idx], role:rolesH[idx], nome:p.nome, numero:p.numero}));
      const campoA=oa.map((p,idx)=>({ref:p, forca:p.forca, energia:p.energia, posicao:slotsA[idx], role:rolesA[idx], nome:p.nome, numero:p.numero}));
      return {
        h, a, campoH, campoA,
        slotsH, slotsA,
        gc:0, gf:0, evs:[],
        subH:{feitas:0, paradas:0}, subA:{feitas:0, paradas:0},
        cartAmareloH:[], cartAmareloA:[],
        jogaramH:new Set(oh.map(p=>p.numero)), jogaramA:new Set(oa.map(p=>p.numero)),
      };
    });
    return {jogos, sims};
  },

  // Escala automaticamente o MELHOR time possível dentro da formação escolhida,
  // usando só jogadores disponíveis (sem lesão/suspensão). Preenche também o banco.
  escalarMelhor(ti){
    const i=(ti==null)?this.myTeam:ti;
    const t=this.teams[i], c=this.cfg[i];
    if(!t||!c) return;
    const slots=[]; (LINHAS_FM[c.formacao]||[]).forEach(linha=>linha.forEach(pos=>slots.push(pos)));
    const disp=t.players.filter(p=>!this.indisponivel(p));
    t.players.forEach(p=>{ c.posEscala[p.numero]='FORA'; delete c.roleEscala[p.numero]; });
    const usados=new Set();
    // atribuição ótima jogador × vaga: cada um na posição em que mais rende,
    // pensando no time inteiro (não vaga por vaga) — ver Escalacao
    Escalacao.atribuir(disp, slots).forEach(({pos,p:melhor})=>{
      if(melhor){
        usados.add(melhor.numero);
        c.posEscala[melhor.numero]=pos;
        const roles=ROLES_POS[pos]||[];
        if(roles.length){
          let bR=roles[0], bOv=-1;
          roles.forEach(r=>{ const ov=Motor.overallEm(melhor,pos,r); if(ov>bOv){bOv=ov;bR=r;} });
          c.roleEscala[melhor.numero]=bR;
        }
      }
    });
    // banco: os melhores que sobraram (até 12)
    disp.filter(p=>!usados.has(p.numero))
      .sort((a,b)=>Motor.melhorGeral(b).ov-Motor.melhorGeral(a).ov).slice(0,12)
      .forEach(p=>{ c.posEscala[p.numero]='BANCO'; });
    this.selPlayer=null;
  },

  jogarRodada(){
    if(this.rodada>=this.fixtures.length || (this.liveState&&this.liveState.playing)) return;
    // começou o Brasileiro: estadual pendente é pulado; em andamento é simulado até o fim
    if(this.estadual && ['pendente','andamento'].includes(this.estadual.status)){
      const st=this.estadual.status; this.resolverEstadualRestante();
      if(st==='andamento' && this.estadual.campeao!=null) this.setStatus('saveStatus','ok',`${this.estadual.nome}: campeão ${this.teams[this.estadual.campeao].nome}`);
    }
    // não deixa entrar em campo desfalcado
    const onze=this.onzeDe(this.myTeam);
    if(onze.length<11){
      const faltam=11-onze.length;
      const disp=Motor.disp(this.teams[this.myTeam]).length;
      const t=this.teams[this.myTeam];
      if(disp<11){
        this.modalFLK({titulo:'Time desfalcado', corpoHTML:this.cartaoDecisao({
            topo:{escudo:this.escudoHTML(t,40), nome:this.esc(t.nome), sub:`Rodada ${this.rodada+1}`},
            destaque:{rotulo:'Não dá pra entrar em campo', titulo:`Só ${disp} atletas disponíveis`, desc:'Lesões e suspensões deixaram o elenco sem 11 jogadores. Contrate no Mercado ou descanse um dia.', tom:'alerta'},
          }),
          botoes:[{txt:'Ir ao Mercado', tipo:'sm', onClick:()=>{ this.showTab('mercado'); }},
                  {txt:'Entendido', tipo:'primary'}]});
        return;
      }
      this.modalFLK({titulo:'Escalação incompleta', corpoHTML:this.cartaoDecisao({
          topo:{escudo:this.escudoHTML(t,40), nome:this.esc(t.nome), sub:`Rodada ${this.rodada+1}`},
          destaque:{rotulo:'Falta gente em campo', titulo:`${onze.length}/11 titulares`, desc:`Falta${faltam>1?'m':''} ${faltam} jogador${faltam>1?'es':''} para fechar o time.`, tom:'alerta'},
          kpis:[{rotulo:'Disponíveis', valor:disp},{rotulo:'Formação', valor:this.cfg[this.myTeam].formacao||'–'}],
        }),
        botoes:[
          {txt:'Ajustar eu mesmo', tipo:'sm', onClick:()=>{ this.showTab('escala'); }},
          {txt:'Completar automaticamente', tipo:'primary', onClick:()=>{ this.escalarMelhor(); this.renderShell(); this.showTab('escala'); }},
        ]});
      return;
    }
    const {jogos,sims}=this.prepararRodada();
    this.liveState={jogos, sims, min:0, timer:null, playing:true, done:false,
                    fase:'1T', // 1T -> intervalo -> 2T -> fim
                    paused:false, subOpen:false};
    Tutorial.aoIniciarPartida();   // D1: dica da 1ª partida
    Som.tocar('apito'); Som.ambiente(true);
    this.showTab('arena');
    this.renderArena();
    this.rodarRelogio();
  },

  MIN_POR_TEMPO:45,

  rodarRelogio(){
    const L=this.liveState;
    // 30s reais por tempo de 45min => 30000/45 ≈ 667ms por minuto
    const tick=()=>{
      if(L.paused||L.subOpen) return;
      L.min++;
      this.simularMinuto();
      this.atualizarPlacaresAoVivo();
      // intervalo ao fim do 1º tempo
      if(L.min===45 && L.fase==='1T'){
        clearInterval(L.timer); L.fase='intervalo'; L.paused=true;
        Som.tocar('apitoIntervalo'); Som.ambiente(false);
        this.abrirIntervalo();
        return;
      }
      if(L.min>=90){ clearInterval(L.timer); L.playing=false; L.done=true; L.fase='fim';
        Som.tocar('apitoFinal'); Som.ambiente(false);
        this.encerrarRodada(); }
    };
    L.timer=setInterval(tick, this.msPorMinuto()); // velocidade configurável (Configurações)
  },

  // simula 1 minuto de TODAS as partidas, com energia dinâmica e força=soma
  simularMinuto(){
    const L=this.liveState; const m=L.min;
    // cartões por minuto por time. Calibrado: leve ~2,0 amarelos/jogo, pesada ~3,2, muito pesada ~4,5
    const cart={leve:0.023,pesada:0.037,muito_pesada:0.052};
    L.sims.forEach(s=>{
      const n0=s.evs.length;
      const cfgH=this.cfg[s.h], cfgA=this.cfg[s.a];
      const fH=Motor.forcaCampo(s.campoH);
      const fA=Motor.forcaCampo(s.campoA);
      const M=this.mandoDe(s.h);
      const pH=Motor.chanceGol(fH,fA,cfgH.estilo,cfgA.estilo,true,M);
      const pA=Motor.chanceGol(fA,fH,cfgA.estilo,cfgH.estilo,false,M);
      if(Math.random()<pH){ s.gc++; const art=this.artilheiro(s.campoH), ast=this.assistente(s.campoH,art);
        if(art&&art.ref) art.ref._golsRodada=(art.ref._golsRodada||0)+1;
        if(ast&&ast.ref) ast.ref._assistRodada=(ast.ref._assistRodada||0)+1;
        s.evs.push({m,tipo:'gol',time:'casa',quem:art?art.nome:'',assist:ast?ast.nome:''}); }
      if(Math.random()<pA){ s.gf++; const art=this.artilheiro(s.campoA), ast=this.assistente(s.campoA,art);
        if(art&&art.ref) art.ref._golsRodada=(art.ref._golsRodada||0)+1;
        if(ast&&ast.ref) ast.ref._assistRodada=(ast.ref._assistRodada||0)+1;
        s.evs.push({m,tipo:'gol',time:'fora',quem:art?art.nome:'',assist:ast?ast.nome:''}); }
      // --- CARTÕES: atribuídos a um jogador real, com 2o amarelo e vermelho direto ---
      this.sortearCartao(s, s.campoH, 'casa', cart[cfgH.marcacao], m);
      this.sortearCartao(s, s.campoA, 'fora', cart[cfgA.marcacao], m);
      // desgaste
      Motor.desgastarMinuto(s.campoH); Motor.desgastarMinuto(s.campoA);
      // CPU faz substituições inteligentes (não no jogo do usuário)
      this.cpuSubstituir(s);
      // D2: estatísticas + narração do MEU jogo
      if(s.h===this.myTeam||s.a===this.myTeam) this.lancesMeuJogo(s, fH, fA, n0);
      // D4: som só pro MEU jogo (e não no "pular")
      if(!L._rapido && (s.h===this.myTeam||s.a===this.myTeam)){
        const meuLado=s.h===this.myTeam?'casa':'fora';
        s.evs.slice(n0).forEach(e=>{
          if(e.tipo==='gol') Som.tocar(e.time===meuLado?'gol':'golContra');
          else if((e.tipo==='amarelo'||e.tipo==='vermelho') && e.time===meuLado) Som.tocar('cartao');
        });
      }
    });
  },

  // sorteia um cartão para um time; trata 2º amarelo como expulsão.
  // 'p' é a probabilidade base por minuto (vem da marcação escolhida).
  sortearCartao(s, campo, lado, pBase, m){
    if(Math.random()>=pBase) return;
    const emCampo=campo.filter(c=>c.ref && !c.ref._expulso);
    if(!emCampo.length) return;
    // quem leva: zagueiros/volantes levam mais; agressividade do jogador pesa
    const RISCO={GK:0.3,DC:1.5,DL:1.2,DR:1.2,WBL:1.2,WBR:1.2,DM:1.6,MC:1.1,ML:0.9,MR:0.9,AMC:0.8,AML:0.7,AMR:0.7,ST:0.8};
    const pesos=emCampo.map(c=>{
      const posFM = PESOS_POS[c.posicao] ? c.posicao : (SLOT_TO_POS[c.posicao]||'MC');
      const agr=(c.ref.attrs && (c.ref.attrs.agression||c.ref.attrs.agressao)) || 50;
      return (RISCO[posFM]??1) * (0.5 + agr/100);
    });
    const tot=pesos.reduce((a,b)=>a+b,0);
    let r=Math.random()*tot, alvo=emCampo[emCampo.length-1];
    for(let i=0;i<emCampo.length;i++){ r-=pesos[i]; if(r<=0){ alvo=emCampo[i]; break; } }
    const p=alvo.ref;
    // quem já está pendurado joga mais leve: 70% de chance de "escapar" do 2º amarelo
    if((p._amarelosJogo||0)>=1 && Math.random()<0.70) return;
    // ~2,5% dos cartões são vermelho direto
    if(Math.random()<0.025){
      p._expulso=true; p._cartaoVermelho=(p._cartaoVermelho||0)+1;
      s.evs.push({m,tipo:'vermelho',time:lado,quem:alvo.nome});
      this.removerDeCampo(s, campo, alvo);
      return;
    }
    p._amarelosJogo=(p._amarelosJogo||0)+1;
    if(p._amarelosJogo>=2){
      p._expulso=true; p._segundoAmarelo=(p._segundoAmarelo||0)+1;
      s.evs.push({m,tipo:'vermelho',time:lado,quem:alvo.nome,motivo:'2º amarelo'});
      this.removerDeCampo(s, campo, alvo);
    } else {
      p._amarelosRodada=(p._amarelosRodada||0)+1;
      s.evs.push({m,tipo:'amarelo',time:lado,quem:alvo.nome});
    }
  },

  // tira o jogador expulso de campo (time joga com menos)
  removerDeCampo(s, campo, alvo){
    const idx=campo.indexOf(alvo);
    if(idx>=0){ this.registrarSaida(s, campo, alvo); campo.splice(idx,1); }
  },
  // quem SAI de campo no meio do jogo (substituído ou expulso) não pode sumir da
  // partida: guarda energia, minutos jogados, posição — pra receber nota, gastar
  // energia, contar gols/assistências e moral de quem jogou (antes só o campo do
  // apito final era processado)
  registrarSaida(s, campo, c){
    if(!c || !c.ref) return;
    const lado = campo===s.campoA ? 'saidaA' : 'saidaH';
    const min = (this.liveState && this.liveState.min!=null) ? this.liveState.min : 90;
    (s[lado]||(s[lado]=[])).push({...c, _minutos:Math.max(1, Math.min(90,min)-(c._entrou||0)), _saiu:min});
  },
    // Quem marca: pondera pelo xG da POSIÇÃO (ST >> ponta > meia > zagueiro) e pelo rendimento.
    // O expoente concentra os gols no centroavante (artilharia realista ~18-22 na temporada).
  artilheiro(campo){
    // Quem marca: pondera pelo xG da POSIÇÃO (ST >> ponta > meia > zagueiro) e pelo rendimento.
    const pool=campo.filter(p=>p.posicao!=='GK');
    if(!pool.length) return campo[0];
    const pesos=pool.map(p=>{
      const posFM = PESOS_POS[p.posicao] ? p.posicao : (SLOT_TO_POS[p.posicao]||'MC');
      const xg = XG_POS[posFM] ?? 0.4;
      const rend = Motor.rendimento(p)/70;          // ~1.0 pra um jogador médio
      return Math.pow(xg, 2.2) * rend + 0.004;      // ^2.2 = concentra no ST
    });
    const tot=pesos.reduce((a,b)=>a+b,0);
    let r=Math.random()*tot;
    for(let i=0;i<pool.length;i++){ r-=pesos[i]; if(r<=0) return pool[i]; }
    return pool[pool.length-1];
  },

  // Quem deu o passe: ~78% dos gols têm assistência. Pondera pela POSIÇÃO
  // (meias/pontas criam mais, zagueiro/goleiro quase nunca) e por passe+visão+cruzamento.
  CHANCE_ASSIST:0.78,
  ASSIST_POS:{GK:0.03,DC:0.15,DL:0.5,DR:0.5,WBL:0.6,WBR:0.6,DM:0.4,MC:0.75,ML:0.85,MR:0.85,AMC:1.0,AML:0.95,AMR:0.95,ST:0.55},
  assistente(campo, autor){
    if(Math.random()>=this.CHANCE_ASSIST) return null;
    const pool=campo.filter(c=>c!==autor && c.ref && !c.ref._expulso);
    if(!pool.length) return null;
    const pesos=pool.map(c=>{
      const posFM = PESOS_POS[c.posicao] ? c.posicao : (SLOT_TO_POS[c.posicao]||'MC');
      const a=c.ref.attrs||{};
      const cria=((a.passing||50)+(a.vision||50)+(a.crossing||50))/150;   // ~1.0 pra um criador médio
      return Math.pow(this.ASSIST_POS[posFM]??0.5, 1.6) * Math.pow(cria, 2) + 0.005;
    });
    const tot=pesos.reduce((x,y)=>x+y,0);
    let r=Math.random()*tot;
    for(let i=0;i<pool.length;i++){ r-=pesos[i]; if(r<=0) return pool[i]; }
    return pool[pool.length-1];
  },

  // CPU: substitui só se AUMENTAR a soma da força em campo (mais desafiador)
  cpuSubstituir(s){
    [['campoH','subH','h','slotsH'],['campoA','subA','a','slotsA']].forEach(([ck,sk,tk,slk])=>{
      if(s[tk]===this.myTeam) return; // usuário controla o dele
      const sub=s[sk];
      if(sub.feitas>=5 || sub.paradas>=3) return;
      if(Math.random()>0.04) return; // ~4%/min de "pensar" numa troca
      const campo=s[ck], team=this.teams[s[tk]];
      const numsEmCampo=new Set(campo.map(p=>p.numero));
      const banco=this.bancoDe(s[tk]).filter(p=>!numsEmCampo.has(p.numero));
      if(!banco.length) return;
      // acha o titular de menor rendimento e um reserva que renda mais na MESMA posição
      let melhorGanho=0, alvo=null, entra=null;
      campo.forEach((tit,idx)=>{
        const slot=s[slk][idx], role=tit.role;
        const rTit=Motor.rendimento(tit, slot, role);
        banco.forEach(res=>{
          // Fase 0: avalia o reserva NO SLOT que ele ocuparia (não no melhor global dele).
          const rRes=Motor.rendimento(res, slot, role);
          const ganho=rRes-rTit;
          if(ganho>melhorGanho){ melhorGanho=ganho; alvo=idx; entra=res; }
        });
      });
      if(alvo!=null && entra && melhorGanho>3){
        const sai=campo[alvo];
        this.registrarSaida(s, campo, sai);
        campo[alvo]={ref:entra, forca:entra.forca, energia:entra.energia,
                     posicao:sai.posicao, role:sai.role, nome:entra.nome, numero:entra.numero,
                     _entrou:this.liveState.min,
                     _minutos:Math.max(1,90-this.liveState.min)};   // A1: minutos que o reserva vai jogar
        sub.feitas++; sub.paradas++;
        (tk===s.h?s.jogaramH:s.jogaramA).add(entra.numero);
        s.evs.push({m:this.liveState.min,tipo:'sub',time:tk===s.h?'casa':'fora',quem:entra.nome});
      }
    });
  },

  pularRodada(){
    const L=this.liveState; if(!L) return;
    clearInterval(L.timer); L.paused=false; L.subOpen=false;
    L._rapido=true;   // sem som de gol em rajada
    // simula o restante instantaneamente
    while(L.min<90){
      L.min++;
      this.simularMinuto();
      if(L.min===45) L.fase='2T'; // pula intervalo
    }
    L.playing=false; L.done=true; L.fase='fim';
    Som.ambiente(false); Som.tocar('apitoFinal');
    this.atualizarPlacaresAoVivo();
    this.encerrarRodada();
  },

  // recomputa placar/último lance de cada jogo e reordena a tabela quando há gol
  atualizarPlacaresAoVivo(){
    const L=this.liveState; const m=L.min;
    this.atualizarMeuJogo();   // D2: painel "Seu jogo"
    const clk=document.getElementById('liveClock');
    if(clk) clk.textContent=m>=90?'FIM':(L.fase==='intervalo'?'INTERVALO':`${m}'`+(m<=45?' · 1ºT':' · 2ºT'));
    const prog=document.getElementById('liveProg');
    if(prog) prog.style.width=Math.min(100,(m/90)*100)+'%';

    let totalGols=0;
    L.sims.forEach((s,i)=>{
      totalGols+=s.gc+s.gf;
      const row=document.getElementById('live-'+i); if(!row) return;
      row.querySelector('.lsc-h').textContent=s.gc;
      row.querySelector('.lsc-a').textContent=s.gf;
      const ultimo=[...s.evs].reverse().find(e=>e.tipo==='gol')||[...s.evs].reverse().find(e=>e.tipo==='sub')||[...s.evs].reverse().find(e=>e.tipo==='amarelo');
      const ev=row.querySelector('.lev');
      if(ultimo){
        const ic=ultimo.tipo==='gol'?'⚽':ultimo.tipo==='sub'?'⇄':'▮';
        const txt=ultimo.tipo==='gol'?`${ultimo.quem||''} ${ultimo.m}'${ultimo.assist?` · 🅰️ ${String(ultimo.assist).split(' ').slice(-1)[0]}`:''}`
                 :ultimo.tipo==='sub'?`entra ${ultimo.quem} ${ultimo.m}'`
                 :`amarelo ${ultimo.m}'`;
        ev.innerHTML=`<span class="lev-ic">${ic}</span> ${txt}`;
        ev.className='lev '+(ultimo.tipo==='gol'?'lev-gol':ultimo.tipo==='sub'?'lev-sub':'lev-card');
      } else { ev.innerHTML=''; ev.className='lev'; }
    });

    if(totalGols!==L._lastGols){
      L._lastGols=totalGols;
      const box=document.getElementById('tabelaBox');
      // só reescreve se o Placar Geral está mostrando a MINHA série/grupo
      const vendoMinha = (!this.arenaSerie || this.arenaSerie===this.divisao)
        && (this.arenaGrupoD==null || this.arenaGrupoD===this.indiceDoGrupo(this.myTeam));
      if(box && !L.done && vendoMinha){ box.innerHTML=this.tabelaHTML(this.deltasAoVivo()); }
    }
  },

  encerrarRodada(){
    const L=this.liveState;
    // guarda de idempotência: se ESTA rodada já foi encerrada, não conta de novo
    // (o relógio e o "pular partida" podem ambos chamar encerrarRodada).
    if(L && L._encerrada) return;
    if(L) L._encerrada=true;
    this.resultados=[];
    this._evoluiu=new Set();   // jogadores já evoluídos nesta rodada (os que jogaram)
    L.sims.forEach(s=>{
      const {h,a,gc,gf,campoH,campoA}=s;
      const H=this.stats[h],A=this.stats[a];
      // no mata-mata a tabela de pontos não muda (o confronto decide, não os pontos)
      if(this.fase!=='ko'){
        H.j++;A.j++; H.gp+=gc;H.gc+=gf; A.gp+=gf;A.gc+=gc;
        if(gc>gf){H.v++;A.d++;H.pts+=3;}
        else if(gf>gc){A.v++;H.d++;A.pts+=3;}
        else {H.e++;A.e++;H.pts++;A.pts++;}
      }
      // --- CONFIANÇA DA DIRETORIA: só na MINHA partida ---
      if(h===this.myTeam || a===this.myTeam){
        const souCasa = h===this.myTeam;
        const advTi   = souCasa ? a : h;
        const meusGols= souCasa ? gc : gf;
        const golsAdv = souCasa ? gf : gc;
        const resultado = meusGols>golsAdv ? 'v' : (meusGols<golsAdv ? 'd' : 'e');
        const exp = this.expectativaJogo(this.myTeam, advTi, souCasa);
        this.aplicarConfianca(exp, resultado, `${({v:'Vitória',e:'Empate',d:'Derrota'})[resultado]} vs ${this.teams[advTi]?.abrev||'?'} ${this.ROTULO_EXP[exp]||''}`);
        // guarda um "recibo" da partida para o aviso pós-rodada
        this._ultimoJogoConf={exp, resultado, adv:this.teams[advTi]?.nome||'', delta:this._ultimoDeltaConf, conf:this.confianca};
        this._ultimoJogo={meus:meusGols, deles:golsAdv, resultado, adv:this.teams[advTi]?.nome||'', advTi, rodada:this.rodada};
        this._coletivaPendente=true;   // coletiva pós-jogo (abre no fecharRodada)
        // --- OBJETIVOS (A3): registra eventos da minha partida ---
        this.registrarEventosObjetivos({resultado, souCasa, meusGols, golsAdv});
        // --- BILHETERIA: só quando MANDO é meu ---
        if(souCasa){
          const renda=this.rendaBilheteria(this.myTeam, advTi);
          const t=this.teams[this.myTeam]; t.saldo=(t.saldo||0)+renda;
          this.addExtrato('Bilheteria vs '+(this.teams[advTi]?.abrev||'?'), +renda);
        }
        // --- TORCIDA: reage ao resultado (clássico pesa o dobro) ---
        this.reagirTorcida({resultado, meusGols, golsAdv, advTi});
      }
      // --- MATCH RATING (A1): nota 0–10 de cada jogador em campo ---
      // Calculado ANTES de limpar _golsRodada, pois a nota lê os gols da partida.
      const resH = gc>gf?'v':(gc<gf?'d':'e');
      const resA = gf>gc?'v':(gf<gc?'d':'e');
      let notasLado=[];
      const notaLado=(campo, gsofTime, res)=>campo.forEach(c=>{ if(!c.ref) return;
        const nota=Rating.matchRating(c.ref, {
          slot:c.posicao, role:c.role,
          golsFeitos:c.ref._golsRodada||0,
          assistencias:c.ref._assistRodada||0,
          golsSofridosTime:gsofTime,
          resultado:res,
          amarelos:c.ref._amarelosRodada||0,
          expulso:!!c.ref._expulso,
          energiaFinal:Math.round(c.energia),
          minutos:c._minutos!=null?c._minutos:90
        });
        if(nota!=null){
          c.ref._notaRodada=nota;                                    // nota da última partida (pra UI da rodada)
          c.ref._somaNotas=(c.ref._somaNotas||0)+nota;               // acumulador temporada
          c.ref._qtdNotas=(c.ref._qtdNotas||0)+1;                    // nº de notas na temporada
          if(nota>(c.ref._melhorNota||0)) c.ref._melhorNota=nota;    // recorde da temporada
          Forma.empurrar(c.ref,'_notas5',nota);                      // forma recente: 5 últimas notas
          notasLado.push(nota);
        }
      });
      // quem saiu no meio do jogo (substituído/expulso) também jogou: entra na nota,
      // na energia, nos gols e na moral
      const todosH=campoH.concat(s.saidaH||[]), todosA=campoA.concat(s.saidaA||[]);
      notasLado=[]; notaLado(todosH, gf, resH);   // a defesa da casa sofreu 'gf' gols
      Forma.registrarTime(this.teams[h], notasLado, resH);
      notasLado=[]; notaLado(todosA, gc, resA);   // a defesa de fora sofreu 'gc' gols
      Forma.registrarTime(this.teams[a], notasLado, resA);
      // A1: craque do jogo do MEU time (maior nota) — pro feedback pós-rodada
      let craqueRef=null;
      if(h===this.myTeam || a===this.myTeam){
        const meuCampo = (h===this.myTeam) ? todosH : todosA;
        let craque=null;
        meuCampo.forEach(c=>{ if(c.ref && c.ref._notaRodada!=null && (!craque || c.ref._notaRodada>craque.nota)){
          craque={nome:c.ref.nome, numero:c.ref.numero, nota:c.ref._notaRodada, gols:c.ref._golsRodada||0, assist:c.ref._assistRodada||0, pos:c.posicao}; craqueRef=c.ref; } });
        this._craqueRodada=craque;
      }
      // A4: atualiza MORAL de todos os jogadores dos dois times (jogaram ou não)
      const jogouSet=new Set([...todosH,...todosA].map(c=>c.ref).filter(Boolean));
      [{ti:h,res:resH},{ti:a,res:resA}].forEach(({ti,res})=>{
        this.teams[ti].players.forEach(p=>{
          const jogou=jogouSet.has(p);
          Rating.atualizarMoralRodada(p, {jogou, resultado:res, nota:jogou?p._notaRodada:null, foiCraque:(p===craqueRef)});
        });
      });
      // grava energia final e conta gols individuais
      todosH.concat(todosA).forEach(c=>{ if(c.ref){
        c.ref.energia=Math.max(0,Math.round(c.energia));
        if(c.ref._golsRodada){
          c.ref.gols=(c.ref.gols||0)+c.ref._golsRodada;              // carreira (acumula sempre)
          c.ref.golsTemp=(c.ref.golsTemp||0)+c.ref._golsRodada;      // temporada atual (zera todo ano)
          delete c.ref._golsRodada;
        }
        if(c.ref._assistRodada){
          c.ref.assist=(c.ref.assist||0)+c.ref._assistRodada;         // carreira
          c.ref.assistTemp=(c.ref.assistTemp||0)+c.ref._assistRodada; // temporada
          delete c.ref._assistRodada;
        }
      }});
      // --- DISCIPLINA: consolida cartões e aplica suspensões ---
      // (percorre os ELENCOS, pois o expulso já foi removido do array 'campo')
      [h,a].forEach(ti=>this.teams[ti].players.forEach(p=>{
        if(p._amarelosRodada){
          p.amarelos=(p.amarelos||0)+p._amarelosRodada;          // acumulado da temporada
          delete p._amarelosRodada;
          // 3 amarelos = 1 jogo de suspensão (padrão brasileiro), e zera o contador
          if(p.amarelos>=3){ p.amarelos-=3; p.suspenso=(p.suspenso||0)+1; p._motivoSusp='3º amarelo'; p._cumpriuAgora=true; }
        }
        if(p._expulso){
          // vermelho direto pega 2 jogos; 2º amarelo pega 1
          const jogos = p._cartaoVermelho ? 2 : 1;
          p.suspenso=(p.suspenso||0)+jogos;
          p._motivoSusp = p._cartaoVermelho ? 'cartão vermelho' : '2º amarelo';
          p.expulsoes=(p.expulsoes||0)+1; p._cumpriuAgora=true;
          delete p._expulso; delete p._cartaoVermelho; delete p._segundoAmarelo;
        }
        delete p._amarelosJogo;   // amarelos do jogo não passam pra próxima partida
      }));
      // conta 'jogos' pra todos que entraram em campo
      const byNumH={}; this.teams[h].players.forEach(p=>byNumH[p.numero]=p);
      const byNumA={}; this.teams[a].players.forEach(p=>byNumA[p.numero]=p);
      s.jogaramH.forEach(n=>{ if(byNumH[n]){ byNumH[n].jogos=(byNumH[n].jogos||0)+1; byNumH[n].jogosTemp=(byNumH[n].jogosTemp||0)+1; } });
      s.jogaramA.forEach(n=>{ if(byNumA[n]){ byNumA[n].jogos=(byNumA[n].jogos||0)+1; byNumA[n].jogosTemp=(byNumA[n].jogosTemp||0)+1; } });
      // --- EVOLUÇÃO Fase 2B: quem JOGOU evolui na posição em que foi ESCALADO ---
      const venceuH=gc>gf, venceuA=gf>gc;
      s.jogaramH.forEach(n=>{ const p=byNumH[n]; if(!p) return;
        let pos=this.posDe(h,n); if(pos==='BANCO'||pos==='FORA') pos=Motor.melhorGeral(p).pos;
        if(Evolucao.aplicarRodada(p,pos,true,venceuH)) Evolucao.recalcForca(p);
        this._evoluiu.add(p);
      });
      s.jogaramA.forEach(n=>{ const p=byNumA[n]; if(!p) return;
        let pos=this.posDe(a,n); if(pos==='BANCO'||pos==='FORA') pos=Motor.melhorGeral(p).pos;
        if(Evolucao.aplicarRodada(p,pos,true,venceuA)) Evolucao.recalcForca(p);
        this._evoluiu.add(p);
      });
      // lesões baseadas na energia final
      const lesH=Motor.checarLesao(campoH.filter(c=>c.ref).map(c=>c.ref));
      const lesA=Motor.checarLesao(campoA.filter(c=>c.ref).map(c=>c.ref));
      [...lesH,...lesA].forEach(()=>{}); // (contador de lesão por jogador já setado em checarLesao? não — abaixo)
      this.resultados.push({h,a,gc,gf});
      // no mata-mata, guarda o placar no confronto (usado para somar ida e volta)
      if(this.fase==='ko' && this.mataMata){
        (this.mataMata.resultados||(this.mataMata.resultados=[])).push({h,a,gc,gf});
      }
    });
    // --- EVOLUÇÃO Fase 2B: quem NÃO jogou evolui na MELHOR posição (menos que quem jogou) ---
    this.teams.forEach(t=>t.players.forEach(p=>{
      if(this._evoluiu.has(p)) return;               // já evoluiu (jogou)
      const mg=Motor.melhorGeral(p);
      if(Evolucao.aplicarRodada(p,mg.pos,false,false)) Evolucao.recalcForca(p);
    }));
    // --- MERCADO Fase 2B: recalcula valor vivo de todos ---
    this.tickMercado();
    this.gerarOfertasIA();   // IA pode fazer ofertas pelos meus jogadores à venda
    this.simularOutrasDivisoes();   // outras séries avançam junto (simulação leve)
    // --- DISCIPLINA: quem estava suspenso cumpriu esta rodada ---
    this.teams.forEach(t=>t.players.forEach(p=>{
      if(p.suspenso>0 && !p._cumpriuAgora){   // não decrementa quem acabou de ser punido nesta rodada
        p.suspenso--;
        if(p.suspenso<=0){ delete p.suspenso; delete p._motivoSusp; }
      }
      delete p._cumpriuAgora;
    }));
    // tira da escalação quem ficou indisponível (lesão/suspensão) — evita entrar com 10
    this.baixas=[];   // avisos para o usuário
    this.teams.forEach((t,ti)=>{
      const c=this.cfg[ti]; if(!c) return;
      t.players.forEach(p=>{
        const ps=c.posEscala[p.numero];
        if(this.indisponivel(p) && ps && ps!=='FORA'){
          if(ti===this.myTeam) this.baixas.push({nome:p.nome, motivo:this.motivoIndisp(p)});
          c.posEscala[p.numero]='FORA';
        }
      });
    });
    this.rodada++;
    this.avancarDias(3); // 1 partida a cada 3 dias
    this.cobrarFolhaSeMes(); // debita salários quando vira o mês (~4 rodadas)
    // --- DEMISSÃO: se a confiança bateu no corte do clube, o treinador cai ---
    if(this.confianca!=null && !this.demitido && this.confianca<=this.corteDemissao()){
      this._demissaoPendente=true;   // exibida no "Fechar" (o usuário vê o resultado antes)
    }
    // ULTIMATO (reunião com a diretoria): no fim do prazo, confiança tem que estar acima do limiar
    if(this.ultimato && !this.demitido && this.rodada>=this.ultimato.rodadaLimite){
      if((this.confianca??0)<=this.ultimato.limiar){ this._demissaoPendente=true; this._motivoDemissao='ultimato'; }
      else this._ultimatoCumprido=true;
      this.ultimato=null;
    }
    this.renderShell();
    // auto-save no Supabase (silencioso)
    this.salvarSupabase(true);
    // fim de temporada?
    if(this.rodada>=this.fixtures.length){
      // fim das rodadas atuais: se há mata-mata pela frente, avança de fase
      if(this.formato && this.formato.tipo==='grupos'){ this.avancarFaseMataMata(); }
      if(this.rodada>=this.fixtures.length) this.tempEncerrada=true;
    }
    this.espelharParaLiga();   // mantém this.ligas[divisão] coerente com o motor ao vivo
    // NÃO redireciona aqui: o usuário fica vendo o resultado da rodada.
    // O fluxo estilo Brasfoot (ir pra Escalação) acontece ao clicar em "Fechar".
  },

  // ---------- MATA-MATA (Série D) ----------
  // Chamado quando as rodadas acabam. Monta a próxima fase (ou encerra a temporada).
  avancarFaseMataMata(){
    const f=this.formato;
    // 1) acabou a fase de grupos → monta a 2ª fase com os classificados (32 desde 05/10/2026)
    if(this.fase==='grupos'){
      const pares=Competicao.montarMataMata(this.grupos,this.stats,i=>this.teams[i].nome,f.avancamPorGrupo);
      if(pares.some(c=>c.includes(this.myTeam))) this.premiarFaseMataMata('classificou','classificou pra 2ª fase');
      else this._eliminacaoPendente=true;   // ficou fora do mata-mata → avisa no fecharRodada
      this.iniciarFaseKO(pares);
      return;
    }
    // 2) já estamos no mata-mata: resolve os confrontos da fase que acabou
    if(this.fase==='ko' && this.mataMata){
      const mm=this.mataMata;
      const vencedores=[], perdedores=[];
      mm.confrontos.forEach(cf=>{
        const jogos=(mm.resultados||[]).filter(r=>
          (r.h===cf[0]&&r.a===cf[1])||(r.h===cf[1]&&r.a===cf[0]));
        const r=Competicao.vencedorDoConfronto(cf[0],cf[1],jogos);
        vencedores.push(r.vencedor); perdedores.push(r.perdedor);
      });
      mm.historico=mm.historico||[];
      mm.historico.push({fase:Competicao.nomeFase(mm.confrontos.length*2), confrontos:mm.confrontos, vencedores, perdedores});
      if(vencedores.includes(this.myTeam)) this.premiarFaseMataMata(vencedores.length, vencedores.length===1?'campeão da Série D':'passou: '+Competicao.nomeFase(mm.confrontos.length*2));
      if(perdedores.includes(this.myTeam)) this._eliminacaoPendente=true;
      // guarda os eliminados das quartas (para a repescagem de acesso)
      if(mm.confrontos.length===4) mm.eliminadosQuartas=perdedores;
      // semifinalistas = os 4 que venceram as quartas → esses SOBEM
      if(mm.confrontos.length===4) mm.semifinalistas=vencedores;
      if(vencedores.length<=1){
        mm.campeao=vencedores[0]??null;
        // acessos: 4 semifinalistas + 2 da repescagem
        const ac=Competicao.acessosSerieD(mm.semifinalistas||[], mm.eliminadosQuartas||[]);
        const repVenc=(ac.repescagem||[]).map(([x,y])=>
          Math.random()< (this.forcaDoTime(x)/(this.forcaDoTime(x)+this.forcaDoTime(y))) ? x : y);
        mm.sobem=[...(mm.semifinalistas||[]), ...repVenc].slice(0,f.acessos);
        this.fase='fim';
        return;
      }
      // monta a próxima fase emparelhando os vencedores
      const pares=[];
      for(let i=0;i<vencedores.length;i+=2) pares.push([vencedores[i],vencedores[i+1]]);
      this.iniciarFaseKO(pares, mm);
    }
  },
  // adiciona as rodadas de IDA e VOLTA da fase de mata-mata aos fixtures
  iniciarFaseKO(pares, mmAnterior){
    const ida=pares.map(([h,a])=>[h,a]);
    const volta=pares.map(([h,a])=>[a,h]);   // manda quem foi visitante na ida
    this.fixtures.push(ida, volta);
    this.mataMata={
      confrontos:pares, resultados:[],
      historico:(mmAnterior&&mmAnterior.historico)||[],
      eliminadosQuartas:(mmAnterior&&mmAnterior.eliminadosQuartas)||null,
      semifinalistas:(mmAnterior&&mmAnterior.semifinalistas)||null,
      faseNome:Competicao.nomeFase(pares.length*2),
    };
    this.fase='ko';
  },
  // Série D: o usuário já caiu? Derivado do estado (não vai pro save).
  // → null (segue vivo / não é Série D) ou {onde:'grupos'|nome da fase, pos, acesso}
  eliminacaoSerieD(){
    if(!this.formato||this.formato.tipo!=='grupos') return null;
    if(this.fase!=='ko' && this.fase!=='fim') return null;
    const mm=this.mataMata, eu=this.myTeam; if(!mm) return null;
    const hist=mm.historico||[];
    const caiu=hist.find(h=>(h.perdedores||[]).includes(eu));
    const acesso=(mm.semifinalistas||[]).includes(eu) || (mm.sobem||[]).includes(eu);
    if(caiu) return {onde:caiu.fase, acesso};
    const jogou=hist.some(h=>(h.confrontos||[]).some(c=>c.includes(eu))) || (mm.confrontos||[]).some(c=>c.includes(eu));
    if(jogou) return null;
    const g=this.grupoDe(eu), cls=g?Competicao.classificarGrupo(this.stats,g,i=>this.teams[i].nome):[];
    return {onde:'grupos', pos:cls.findIndex(s=>s.i===eu)+1, acesso:false};
  },
  textoEliminacao(e){
    if(!e) return '';
    if(e.onde==='grupos') return `eliminado na fase de grupos (${e.pos}º no grupo)`;
    return `eliminado: ${e.onde}${e.acesso?' · acesso garantido':''}`;
  },
  // aviso quando o usuário sai da Série D (fica fora do mata-mata ou perde um confronto)
  abrirEliminacao(){
    const e=this.eliminacaoSerieD(); if(!e) return;
    const t=this.teams[this.myTeam], f=this.formato;
    const restam=Math.max(0,this.fixtures.length-this.rodada);
    const destaque = e.onde==='grupos'
      ? {rotulo:'Fim da linha', titulo:`${e.pos}º no grupo`, desc:`Só os ${f.avancamPorGrupo} primeiros de cada grupo vão ao mata-mata. Desempate: pontos › saldo › gols pró.`, tom:'alerta'}
      : e.acesso
        ? {rotulo:'Caiu no mata-mata', titulo:e.onde, desc:'Mas o acesso à Série C já está garantido!'}
        : {rotulo:'Caiu no mata-mata', titulo:e.onde, desc:'O acesso ficou pra próxima temporada.', tom:'alerta'};
    this.modalFLK({fila:true, titulo:e.acesso?'🏁 Fim da campanha':'🚫 Eliminado da Série D', corpoHTML:this.cartaoDecisao({
        topo:{escudo:this.escudoHTML(t,48), nome:this.esc(t.nome), sub:`Temporada ${this.temporada} · Série ${this.divisao}`},
        destaque,
        kpis:[{rotulo:'Rodadas restantes', valor:String(restam)},{rotulo:'Seus jogos', valor:'Nenhum'}],
      }),
      botoes:restam?[
        {txt:'Acompanhar rodada a rodada', tipo:'sm'},
        {txt:'Simular até o fim ▸', tipo:'primary', onClick:()=>this.simularRestoTemporada()},
      ]:[{txt:'Entendido', tipo:'primary'}]});
  },
  // usuário sem jogos até o fim (eliminado): roda as rodadas restantes sem ao vivo
  simularRestoTemporada(){
    if(this.liveState&&this.liveState.playing) return;
    let n=0; this._simulandoResto=true;
    try{
      while(n<20 && this.rodada<this.fixtures.length && !this.tempEncerrada){
        if(this.proximoAdversario()) break;          // segurança: tem jogo dele → para
        this.jogarRodada(); const L=this.liveState; if(!L) break;
        this.pularRodada(); this.liveState=null; n++;
      }
    } finally { this._simulandoResto=false; }
    this.fecharRodada();
    if(this.tempEncerrada){ this.showTab('arena'); this.renderArena(); }
  },
  forcaDoTime(ti){
    const t=this.teams[ti]; if(!t) return 1;
    // Fase 0: usa a escalação/formação ATUAL do time (não um 4-3-3 fabricado),
    // pra que o "favorito" do presidente use o mesmo time que entra em campo.
    const c=this.cfg[ti];
    if(c && this.onzeDe(ti).length>=7){
      return Motor.forcaOnze(this.onzeDe(ti), this.slotsDe(ti), this.rolesDe(ti))||1;
    }
    return Motor.forcaOnze(Motor.escalarAuto(t,c?.formacao||'4-3-3'),null)||1;
  },

  /* ============================================================
     CONFIANÇA DA DIRETORIA (o "HP do treinador")
     - começa em 60 ao assumir o clube; vai de 0 a 100.
     - sobe/desce no apito final de CADA partida do usuário,
       cruzando a EXPECTATIVA pré-jogo com o RESULTADO.
     - a nota de corte (demissão) depende do NÍVEL do clube = divisão.
     ============================================================ */
  CONF_INICIAL:60,
  // corte de demissão por divisão: elite tem paciência mínima; pequenos, muita.
  corteDemissao(div){ return ({A:45,B:30,C:10,D:10})[div||this.divisao]||10; },
  // matriz [expectativa][resultado] → delta de confiança (números definidos com o Dart)
  MATRIZ_CONF:{
    favorito:   {v:+2,  e:-5, d:-12},
    ligeiro:    {v:+4,  e:-2, d:-6 },
    equilibrado:{v:+6,  e:+1, d:-3 },
    azarao:     {v:+10, e:+4, d:-1 },
    impossivel: {v:+15, e:+8, d:0  },
  },
  // classifica a partida em 5 categorias comparando forças (escala de forcaOnze,
  // que é a média por jogador ~50-70). Mando percentual via Motor.MANDO_PCT (Fase 0).
  expectativaJogo(meuTi, advTi, mando){
    // mando na escala da força média: o mando do motor (+30% nos dois lados, sobre força³)
    // equivale a ~+8% de força média → entre iguais, quem joga em casa é "ligeiro favorito"
    const fm=1+Motor.MANDO_PCT*0.27;
    const fMeu=this.forcaDoTime(meuTi)*(mando?fm:1);
    const fAdv=this.forcaDoTime(advTi)*(mando?1:fm);
    const dif=fMeu-fAdv;
    if(dif>=10)  return 'favorito';     // ~1.5 divisões acima
    if(dif>=4)   return 'ligeiro';
    if(dif>-4)   return 'equilibrado';
    if(dif>-10)  return 'azarao';
    return 'impossivel';
  },
  // frases genéricas do presidente por expectativa (variam a cada leitura, sem revelar pontos)
  falaPresidente(exp){
    const F={
      favorito:[
        'Esse adversário está muito abaixo do nosso nível. Só a vitória interessa.',
        'A torcida não vai aceitar tropeço num jogo desses. Vença.',
        'No papel é fácil. Não quero surpresas negativas aqui.',
        'Um time do nosso tamanho não pode vacilar contra esses caras.',
      ],
      ligeiro:[
        'Somos um pouco melhores. Espero que a gente saia com os três pontos.',
        'Jogo pra vencer, mas sem relaxar. Eles podem incomodar.',
        'Temos favoritismo. Confio que você traz o resultado.',
        'É pra ganhar, mas respeitando o adversário.',
      ],
      equilibrado:[
        'Jogo duro, times parelhos. Um empate não seria um desastre.',
        'Partida equilibrada. Vamos com tudo, mas sei que é difícil.',
        'Aqui vale a estratégia. Confio no seu trabalho.',
        'Qualquer resultado é possível. Faça um bom jogo.',
      ],
      azarao:[
        'Eles são favoritos, mas quero ver raça em campo.',
        'Ninguém aposta na gente. Surpreenda todo mundo.',
        'Jogo difícil. Um pontinho já seria muito bem-vindo.',
        'Sabemos que é complicado. Deixe o time inteiro na luta.',
      ],
      impossivel:[
        'Missão quase impossível. Não cobro resultado, cobro postura.',
        'Ninguém espera nada aqui. Segure o que der pra segurar.',
        'É David contra Golias. Qualquer ponto será uma façanha.',
        'Sei que é grande demais pra gente. Faça o seu melhor e sem pressão.',
      ],
    };
    const arr=F[exp]||F.equilibrado;
    return arr[Math.floor(Math.random()*arr.length)];
  },
  // aplica o delta de confiança após a MINHA partida encerrar
  aplicarConfianca(exp, resultado, motivo){
    const d=(this.MATRIZ_CONF[exp]||this.MATRIZ_CONF.equilibrado)[resultado]||0;
    this.mudarConfianca(d, motivo||'Resultado');
    this._ultimoDeltaConf=d;
    return d;
  },
  // texto curto do humor da diretoria (usado no painel/escalação)
  humorDiretoria(){
    const c=this.confianca==null?this.CONF_INICIAL:this.confianca;
    const corte=this.corteDemissao();
    if(c<=corte+5)  return {txt:'Beira da demissão',           cor:'var(--loss)'};
    if(c<45)        return {txt:'Muito insatisfeita',          cor:'var(--loss)'};
    if(c<60)        return {txt:'Sob pressão',                 cor:'#e8c547'};
    if(c<75)        return {txt:'Tranquila',                   cor:'var(--lemon)'};
    if(c<90)        return {txt:'Satisfeita com o trabalho',   cor:'var(--lemon)'};
    return {txt:'Você é ídolo da diretoria', cor:'var(--lemon)'};
  },
  // próximo adversário do usuário na rodada atual (índice do time, ou null)
  proximoAdversario(){
    const jogos=this.fixtures&&this.fixtures[this.rodada]; if(!jogos) return null;
    for(const [h,a] of jogos){
      if(h===this.myTeam) return {ti:a, casa:true};
      if(a===this.myTeam) return {ti:h, casa:false};
    }
    return null;   // usuário não joga esta rodada (ex.: eliminado no mata-mata)
  },
  // painel "recado do presidente" + barra de confiança (topo da Escalação)
  painelPresidenteHTML(){
    if(this.confianca==null) this.confianca=this.CONF_INICIAL;
    const conf=Math.round(this.confianca);
    const corte=this.corteDemissao();
    const humor=this.humorDiretoria();
    const adv=this.proximoAdversario();
    // fala estável durante a rodada: memoiza por (temporada,rodada,adversário)
    let fala;
    if(adv){
      const exp=this.expectativaJogo(this.myTeam, adv.ti, adv.casa);
      const chave=`${this.temporada}|${this.rodada}|${adv.ti}`;
      if(this._falaChave!==chave){ this._falaChave=chave; this._falaCache=this.falaPresidente(exp); }
      fala=this._falaCache;
    } else {
      fala='Sem jogo para você nesta rodada. Aproveite para ajustar o elenco.';
    }
    const advNome=adv?this.teams[adv.ti].nome:'—';
    const mando=adv?(adv.casa?'em casa':'fora'):'';
    // largura da barra e marcador do corte de demissão
    const pct=Math.max(0,Math.min(100,conf));
    const cortePct=Math.max(0,Math.min(100,corte));
    return `
      <div class="pres-wrap">
        <div class="pres-fala">
          <div class="pres-avatar">🤵</div>
          <div class="pres-txt">
            <div class="pres-h">Presidente ${adv?`· próximo: <b>${advNome}</b> (${mando})`:''}</div>
            <div class="pres-msg">“${fala}”</div>
          </div>
        </div>
        <div class="pres-conf">
          <div class="pres-conf-top">
            <span>Confiança da diretoria</span>
            <b style="color:${humor.cor}">${conf} · ${humor.txt}</b>
          </div>
          <div class="pres-bar">
            <div class="pres-bar-fill" style="width:${pct}%;background:${humor.cor}"></div>
            <div class="pres-bar-corte" style="left:${cortePct}%" title="Demissão se cair até ${corte}"></div>
          </div>
          <div class="pres-conf-sub">Demissão se a confiança cair até <b>${corte}</b> (nível ${this.divisao})</div>
        </div>
      </div>`;
  },

  // folha salarial: cobrada a cada 4 rodadas (1 "mês"). Debita de todos os times.
  cobrarFolhaSeMes(){
    const mesAgora=Math.floor(this.rodada/4);
    if(this.ultimoMesPago==null) this.ultimoMesPago=0;
    if(mesAgora>this.ultimoMesPago){
      this.ultimoMesPago=mesAgora;
      this.teams.forEach((t,ti)=>{
        const folha=this.folhaDe(ti);
        const patroc=this.patrocinioMensal(ti);   // receita mensal fixa (fecha o ciclo)
        t.saldo=(t.saldo||0)-folha+patroc;
      });
      // registra no extrato do MEU time (receita e despesa separadas)
      this.addExtrato('Patrocínio mensal', +this.patrocinioMensal(this.myTeam));
      this.addExtrato('Folha salarial', -this.folhaDe(this.myTeam));
      this.cobrarParcelaEmprestimo();             // parcela do empréstimo, se houver
    }
  },

  // folha mensal de um time = soma dos salários (salario está em milhares/mês)
  folhaDe(i){
    const t=this.teams[i]; if(!t) return 0;
    return Math.round(t.players.reduce((s,p)=>s+(p.salario||0),0)*1000);
  },

  /* ============================================================
     RECEITAS (Fase 3.5) — patrocínio, bilheteria, premiação, empréstimo
     Filosofia: fechar o ciclo econômico sem virar planilha. Números
     redondos, poucas alavancas, tudo cai no extrato do usuário.
     ============================================================ */
  // patrocínio mensal por nível de divisão (base) — creditado junto da folha
  // D era 5e5 (05/10/2026): a folha mediana é 0,69 M/mês em TODAS as séries e na D comia a receita inteira
  PATROC_BASE:{A:6e6, B:2.5e6, C:1.2e6, D:8e5},
  patrocinioMensal(ti){
    const t=this.teams[ti]; if(!t) return 0;
    const base=this.PATROC_BASE[t.divisao]||5e5;
    // para o usuário, a confiança da diretoria valoriza o contrato (±25%)
    if(ti===this.myTeam && this.confianca!=null){
      const fator=0.75+(this.confianca/100)*0.5;   // conf 0→0.75, 100→1.25
      return Math.round(base*fator);
    }
    return Math.round(base);
  },
  // capacidade de estádio aproximada por divisão (bilheteria)
  CAP_ESTADIO:{A:45000, B:28000, C:16000, D:8000},
  PRECO_INGRESSO:{A:60, B:40, C:25, D:15},
  // renda de UM jogo em casa: público (influenciado por confiança e adversário) × preço
  rendaBilheteria(ti, advTi){
    const t=this.teams[ti]; if(!t) return 0;
    const cap=this.CAP_ESTADIO[t.divisao]||8000;
    const preco=this.PRECO_INGRESSO[t.divisao]||15;
    // ocupação base 55%, sobe com confiança (usuário) e com o tamanho do adversário
    let ocup=0.55;
    if(ti===this.myTeam){
      ocup += (this.humorTorcida()-60)/100*0.5;                            // torcida enche (ou esvazia) o estádio
      if(this.confianca!=null) ocup += (this.confianca-60)/100*0.12;      // diretoria confiante investe na divulgação
    }
    if(advTi!=null){
      const fAdv=this.forcaBaseTime(advTi), fMe=this.forcaBaseTime(ti);
      if(fAdv>=fMe) ocup += 0.12;   // clássico/jogo grande enche mais
    }
    ocup=Math.max(0.25,Math.min(1,ocup));
    return Math.round(cap*ocup*preco);
  },
  /* ---------- HUMOR DA TORCIDA (§6.1 item 13) ----------
     0–100 (neutra 60). Vitória +, derrota −; goleada pesa mais; CLÁSSICO
     (rival da mesma cidade) vale o dobro. Volta devagar pro neutro.
     Enche ou esvazia o estádio → bilheteria (rendaBilheteria). */
  TORCIDA_NEUTRA:60,
  humorTorcida(){ return this.torcida==null?this.TORCIDA_NEUTRA:this.torcida; },
  // mando do jogo com 'ti' de mandante: base fixa; se o mandante sou EU, a torcida mexe
  // (neutra 60 = base; cada 40 pontos de humor = ±MANDO_TORCIDA). IA: torcida neutra.
  mandoDe(ti){
    const base=Motor.MANDO_PCT;
    if(ti!==this.myTeam) return base;
    const d=(this.humorTorcida()-this.TORCIDA_NEUTRA)/40*Motor.MANDO_TORCIDA;
    return Math.max(base-Motor.MANDO_TORCIDA, Math.min(base+Motor.MANDO_TORCIDA, base+d));
  },
  ehClassico(a,b){ const A=this.teams[a], B=this.teams[b]; return !!(A&&B&&A.cidade&&B.cidade&&A.cidade===B.cidade); },
  reagirTorcida({resultado, meusGols, golsAdv, advTi}){
    let d = resultado==='v'?4 : resultado==='d'?-5 : 0;
    const saldo=(meusGols||0)-(golsAdv||0);
    if(saldo>=3) d+=2; else if(saldo<=-3) d-=3;
    const classico=this.ehClassico(this.myTeam, advTi);
    if(classico) d*=2;
    let h=this.humorTorcida()+d;
    h += (this.TORCIDA_NEUTRA-h)*0.03;
    this.torcida=Math.max(0,Math.min(100,Math.round(h*10)/10));
    this._ultimoTorcida={d:Math.round(d), classico};
    return this.torcida;
  },
  estadoTorcida(h){
    h=h==null?this.humorTorcida():h;
    if(h>=80) return {txt:'Eufórica', ic:'🔥', cor:'var(--lemon)'};
    if(h>=65) return {txt:'Animada', ic:'😃', cor:'var(--lemon)'};
    if(h>=45) return {txt:'Desconfiada', ic:'😐', cor:'#e8c547'};
    if(h>=30) return {txt:'Impaciente', ic:'😠', cor:'var(--loss)'};
    return {txt:'Revoltada', ic:'🤬', cor:'var(--loss)'};
  },

  // premiação por acesso (subir de divisão) e por título
  PREMIO_ACESSO:{A:0, B:15e6, C:6e6, D:2.5e6},  // prêmio ao CHEGAR nessa divisão
  premiarAcesso(divAlcancada){
    const v=this.PREMIO_ACESSO[divAlcancada]||0;
    if(v>0){ const t=this.teams[this.myTeam]; t.saldo=(t.saldo||0)+v; this.addExtrato('Premiação por acesso à Série '+divAlcancada, +v); }
    return v;
  },
  premiarTitulo(nome, valor){
    const t=this.teams[this.myTeam]; t.saldo=(t.saldo||0)+valor;
    this.addExtrato('Premiação: '+nome, +valor);
  },
  // ---- EMPRÉSTIMO (estilo Brasfoot) ----
  // teto do empréstimo por divisão; parcela em N meses com juros simples
  TETO_EMPRESTIMO:{A:40e6, B:18e6, C:8e6, D:3e6},
  JUROS_EMPRESTIMO:0.15,       // 15% no total
  PARCELAS_EMPRESTIMO:10,      // 10 "meses" (rodadas/4)
  emprestimoDisponivel(){
    const t=this.teams[this.myTeam];
    const teto=this.TETO_EMPRESTIMO[t.divisao]||3e6;
    const jaDeve=(this.emprestimo&&this.emprestimo.saldoDevedor)||0;
    return Math.max(0, teto-jaDeve);
  },
  pedirEmprestimo(valor){
    valor=Math.round(valor);
    if(!(valor>0)) return {ok:false,msg:'Valor inválido.'};
    if(valor>this.emprestimoDisponivel()) return {ok:false,msg:'Acima do limite de crédito do clube.'};
    const t=this.teams[this.myTeam];
    const total=Math.round(valor*(1+this.JUROS_EMPRESTIMO));
    const parcela=Math.round(total/this.PARCELAS_EMPRESTIMO);
    // acumula sobre um empréstimo existente
    if(!this.emprestimo) this.emprestimo={saldoDevedor:0, parcela:0, parcelasRestantes:0};
    this.emprestimo.saldoDevedor+=total;
    this.emprestimo.parcelasRestantes=Math.max(this.emprestimo.parcelasRestantes, this.PARCELAS_EMPRESTIMO);
    this.emprestimo.parcela+=parcela;
    t.saldo=(t.saldo||0)+valor;
    this.addExtrato('Empréstimo bancário', +valor);
    return {ok:true, msg:`Crédito de ${this.fmtReais(valor)} liberado. Você pagará ${this.PARCELAS_EMPRESTIMO}x de ${this.fmtReais(parcela)}.`};
  },
  // débito mensal da parcela do empréstimo (chamado junto da folha)
  cobrarParcelaEmprestimo(){
    const e=this.emprestimo; if(!e||e.parcelasRestantes<=0) return;
    const t=this.teams[this.myTeam];
    const pg=Math.min(e.parcela, e.saldoDevedor);
    t.saldo=(t.saldo||0)-pg;
    e.saldoDevedor=Math.max(0,e.saldoDevedor-pg);
    e.parcelasRestantes--;
    this.addExtrato('Parcela do empréstimo', -pg);
    if(e.parcelasRestantes<=0 || e.saldoDevedor<=0){ e.parcela=0; e.parcelasRestantes=0;
      if(e.saldoDevedor<=0) this.emprestimo=null; }
  },

  /* ---------- MERCADO / VALOR VIVO (Fase 2B) ---------- */
  /* ---------- ECONOMIA POR SÉRIE (06/10/2026) ----------
     Antes: salário igual em todas as séries (~35 mil, do banco) e curva de valor
     rasa (força^5,2) — o jogador mediano da Série D custava mais que o caixa de um
     clube da D, e na Série A sobrava fortuna. Agora PREÇO e SALÁRIO vêm da força,
     calibrados pra cada série se pagar:
       preço mediano ≈ 45% da receita anual de um clube da D … ≈ 30% na A;
       folha ≈ 50–65% da receita em todas as séries.
     Preço considera também o POTENCIAL (jovem promissor vale bem); salário só a
     força ATUAL (o jogador cobra pelo que joga hoje). */
  VALOR_K:585e6, VALOR_N:8.5,            // 52 → ~2 M · 70 → ~28 M · 80 → ~88 M · 90 → ~240 M
  curvaValor(ov){
    return this.VALOR_K*Math.pow(Math.max(0,ov)/100, this.VALOR_N);
  },
  SAL_REF:220, SAL_EXP:7.3,              // mil/mês: 52 → ~25 · 58 → ~55 · 64 → ~115 · 70 → 220 · 80 → ~580
  salarioMercado(p){
    const ov=Motor.melhorGeral(p).ov;
    return Math.max(3, Math.round(this.SAL_REF*Math.pow(Math.max(1,ov)/70, this.SAL_EXP)));
  },
  fatorIdadeValor(age){
    if(age<=20) return 0.85;
    if(age<=26) return 1.0;               // pico de valor
    if(age<=29) return 0.85;
    if(age<=31) return 0.60;
    if(age<=33) return 0.38;
    return 0.20;
  },
  fatorContratoValor(meses){
    const m=meses||0;
    if(m>=30) return 1.0; if(m>=18) return 0.9; if(m>=12) return 0.75;
    if(m>=6) return 0.55; return 0.35;
  },
  fatorPosValor(setorNat){ return ({ATQ:1.15,MEI:1.05,DEF:0.95,GK:0.9})[setorNat]||1.0; },
  // credibilidade do upside: jovem = potencial crível; velho = quase nada.
  fatorConfiancaIdade(age){
    if(age<=19) return 1.0; if(age<=21) return 0.85; if(age<=24) return 0.6;
    if(age<=27) return 0.3; if(age<=30) return 0.1; return 0;
  },
  // Nível A: valor determinístico ancorado no overall atual + prêmio de potencial.
  valorNivelA(p){
    const mg=Motor.melhorGeral(p);
    const base=this.curvaValor(mg.ov)
      * this.fatorIdadeValor(p.idade)
      * this.fatorContratoValor(p.contratoMeses)
      * this.fatorPosValor(p.setorNat);
    // potencial: o preço usa uma força EFETIVA = força + parte do caminho até o potencial
    // (jovem crível anda metade do caminho; veterano, nada). Com a curva íngreme, somar a
    // diferença em dinheiro explodia (garoto da D com potencial 65 valia ~10 M).
    const pot=p.potential||mg.ov;
    const ovEf=mg.ov+Math.max(0,pot-mg.ov)*this.fatorConfiancaIdade(p.idade)*0.5;
    const premio=Math.max(0, this.curvaValor(ovEf)-this.curvaValor(mg.ov))
      * this.fatorIdadeValor(p.idade) * this.fatorContratoValor(p.contratoMeses) * this.fatorPosValor(p.setorNat);
    // A4: moral tempera o valor (insatisfeito vale menos; motivado, um pouco mais). Suave: ±5%.
    const m=(p.moral!=null)?p.moral:65;
    const fMoral = 1 + (m-65)/100*0.5;   // moral 0→0.675, 65→1.0, 100→1.175 → clamp abaixo
    return (base+premio) * Math.max(0.9, Math.min(1.05, fMoral));
  },
  // valor final exibido = Nível A * market_factor (Nível B, salvo no snapshot)
  valorDe(p){
    const mf=(p._mktFactor!=null)?p._mktFactor:1.0;
    return Math.round(this.valorNivelA(p)*mf);
  },
  // tick de mercado por rodada: atualiza market_factor com mean-reversion + ruído,
  // grava o valor final em p.valor (o que o banco/UI mostram).
  tickMercado(){
    this.teams.forEach(t=>t.players.forEach(p=>{
      if(p._mktFactor==null) p._mktFactor=1.0;
      // ruído pequeno + reversão à média (sempre puxa de volta a 1.0)
      const ruido=(Math.random()*2-1)*0.04;         // ±4%
      const reversao=(1.0 - p._mktFactor)*0.25;     // 25% de volta ao centro
      let mf=p._mktFactor+ruido+reversao;
      mf=Math.max(0.75, Math.min(1.35, mf));        // trava 0.75..1.35
      p._mktFactor=mf;
      const vAnt=p.valor;
      p.valor=+(this.valorDe(p)/1e6).toFixed(1);    // valor em MILHÕES (formato do banco)
      if(vAnt!=null) p._valorTend=p.valor-vAnt;      // variação da rodada (pista indireta)
    }));
  },

  /* ---------- TRANSFERÊNCIAS / NEGOCIAÇÃO (Fase 2B) ---------- */
  // acha o time (índice) dono de um jogador por pid
  timeDoJogador(pid){
    for(let i=0;i<this.teams.length;i++){ if(this.teams[i].players.some(p=>p.pid===pid)) return i; }
    return -1;
  },
  // valor de mercado em reais (não milhões)
  valorMercadoReais(p){ return this.valorDe(p); },

  // executa a transferência: move o jogador do time origem pro destino e move o dinheiro.
  // retorna {ok, msg}. Não mexe em cfg/escalação além de tirar de campo quem saiu.
  executarTransferencia(pid, tiDestino, preco){
    const tiOrigem=this.timeDoJogador(pid);
    if(tiOrigem<0) return {ok:false,msg:'Jogador não encontrado.'};
    if(tiOrigem===tiDestino) return {ok:false,msg:'Jogador já é do time.'};
    const orig=this.teams[tiOrigem], dest=this.teams[tiDestino];
    const idx=orig.players.findIndex(p=>p.pid===pid); const p=orig.players[idx];
    if((dest.saldo||0)<preco) return {ok:false,msg:'Saldo insuficiente.'};
    // dinheiro
    dest.saldo=(dest.saldo||0)-preco;
    orig.saldo=(orig.saldo||0)+preco;
    // move
    orig.players.splice(idx,1);
    // evita conflito de número no destino
    const usados=new Set(dest.players.map(q=>q.numero));
    if(usados.has(p.numero)){ let n=1; while(usados.has(n)) n++; p.numero=n; }
    p.aVenda=false;
    if(tiDestino===this.myTeam) p._chegou={t:this.temporada||1, r:this.rodada||0}; else delete p._chegou;
    dest.players.push(p);
    // reescala só os times da IA (preserva a escalação manual do MEU time)
    if(tiOrigem!==this.myTeam) this.cfg[tiOrigem]=this.cfgInicial(orig);
    if(tiDestino!==this.myTeam) this.cfg[tiDestino]=this.cfgInicial(dest);
    // extrato do meu time se envolvido
    if(tiDestino===this.myTeam) this.addExtrato('Compra: '+p.nome, -preco);
    if(tiOrigem===this.myTeam){ this.addExtrato('Venda: '+p.nome, +preco); Som.tocar('moeda'); }
    return {ok:true,msg:`${p.nome} → ${dest.nome} por ${this.fmtReais(preco)}`, jogador:p, tiOrigem, tiDestino};
  },

  // IA decide sobre a SUA oferta de compra por um jogador do time 'ti'.
  // retorna {decisao:'aceita'|'recusa'|'contra', contra?:valor, fala:texto}
  // preço que o clube REALMENTE pede: valor de mercado × apego (jovem o clube segura mais)
  precoPedido(p){
    const vm=this.valorMercadoReais(p);
    const apego = p.idade<=21 ? 1.25 : p.idade<=26 ? 1.1 : 0.95;
    return vm*apego;
  },
  /* ---------- Balanceamento do mercado (05/10/2026) ----------
     1) INTERESSE do jogador: craque de série MAIOR não troca de bom grado por um
        clube pequeno. Mede o quanto ele está acima do nível da série do comprador
        (força média dos clubes daquela série): até +4 vem normal; de +4 a +14 vem,
        mas pede salário maior (+10% por ponto, até +100%); acima de +14 recusa. Comprar de série
        igual ou menor que a sua: sem restrição. (Antes: o time da Série D comprava
        titular da Série A e era o mais forte das 96 na 1ª temporada.)
     2) RECÉM-CONTRATADO não pode ser revendido por 8 rodadas (ou até a virada da
        temporada): fecha a arbitragem compra-a-95%/revende-em-leilão-a-140%. */
  REVENDA_RODADAS:8, INTERESSE_FOLGA:4, INTERESSE_TETO:14,
  forcaRefDivisao(div){
    const k=(this.temporada||1)+'-'+(this.rodada||0)+'-'+div;
    if(this._refDiv && this._refDiv.k===k) return this._refDiv.v;
    const ts=this.teams.map((t,i)=>i).filter(i=>this.teams[i].divisao===div);
    const v=ts.length ? ts.reduce((a,i)=>a+Menu.forcaTime(i),0)/ts.length : 60;
    this._refDiv={k, v}; return v;
  },
  interesseJogador(p, tiOrigem){
    const rank={A:0,B:1,C:2,D:3}, eu=this.teams[this.myTeam], orig=this.teams[tiOrigem!=null?tiOrigem:this.timeDoJogador(p.pid)];
    if(!eu || !orig || (rank[eu.divisao]??3)<=(rank[orig.divisao]??3)) return {ok:true, mult:1, gap:0};
    const gap=Math.round(Motor.melhorGeral(p).ov - this.forcaRefDivisao(eu.divisao));
    if(gap<=this.INTERESSE_FOLGA) return {ok:true, mult:1, gap};
    if(gap<=this.INTERESSE_TETO) return {ok:true, mult:+(1+(gap-this.INTERESSE_FOLGA)*0.1).toFixed(2), gap,
      motivo:`Joga a Série ${orig.divisao}: pra descer pra Série ${eu.divisao} só com salário maior.`};
    return {ok:false, mult:0, gap, motivo:`“Não troco a Série ${orig.divisao} pela Série ${eu.divisao}.” Ele está muito acima do nível da sua série — suba de divisão primeiro.`};
  },
  // passo de arredondamento de valores de negociação: R$ 10 mil abaixo de R$ 2 M, R$ 100 mil acima
  passoValor(v){ return (v||0)<2e6 ? 1e4 : 1e5; },
  podeRevender(p){
    const c=p && p._chegou; if(!c) return true;
    if(c.t!==(this.temporada||1)) return true;
    return (this.rodada||0) >= c.r+this.REVENDA_RODADAS;
  },
  rodadaLiberaRevenda(p){ const c=p&&p._chegou; return c ? c.r+this.REVENDA_RODADAS+1 : 0; },
  avaliarOfertaCompra(pid, oferta){
    const p=this.teams[this.timeDoJogador(pid)].players.find(x=>x.pid===pid);
    const alvo=this.precoPedido(p);            // preço que o clube realmente quer
    // regra monotônica: oferecer MAIS nunca pode dar resultado PIOR.
    // (antes aceitava só com alvo+5%; entre alvo e alvo+5% a contraproposta —
    //  média entre oferta e alvo — saía ABAIXO do que o jogador ofereceu)
    // o clube LEMBRA a contraproposta que já fez nesta rodada: oferecer esse valor
    // (ou mais) fecha, e subir a oferta nunca faz o clube pedir mais do que já pediu
    const memo=(this._contras||(this._contras={}))[pid];
    const pedido=(memo && memo.rodada===this.rodada && memo.temporada===this.temporada) ? memo.valor : null;
    if(oferta>=alvo || (pedido!=null && oferta>=pedido)) return {decisao:'aceita', fala:'Fechado! Ele é seu.'};
    if(oferta<alvo*0.6)   return {decisao:'recusa', fala:'Proposta muito baixa. Nem vamos considerar.'};
    // contrapropõe no meio do caminho, arredondado PRA CIMA em R$ 100 mil,
    // sempre ACIMA da oferta e nunca acima do alvo (arredondado) nem do que já pediu
    const passo=this.passoValor(alvo), teto=Math.ceil(alvo/passo)*passo;   // passo proporcional (era R$ 100 mil fixo: +25% em jogador de R$ 400 mil)
    let contra=Math.min(teto, Math.max(Math.ceil((oferta+alvo)/2/passo)*passo, Math.floor(oferta/passo)*passo+passo));
    if(pedido!=null) contra=Math.min(contra, pedido);
    this._contras[pid]={valor:contra, rodada:this.rodada, temporada:this.temporada};
    return {decisao:'contra', contra, fala:`Nesse valor não sai. Aceitamos por ${this.fmtReais(contra)}.`};
  },

  // Gera ofertas da IA pelos SEUS jogadores marcados à venda (chamado no fim da rodada).
  // Guarda em this.ofertasRecebidas pra UI mostrar.
  gerarOfertasIA(){
    if(!this.ofertasRecebidas) this.ofertasRecebidas=[];
    this.tickLeiloes();   // leilões abertos: uma rodada de lances
    const meu=this.teams[this.myTeam];
    meu.players.filter(p=>p.aVenda && this.podeRevender(p)).forEach(p=>{
      // já tem oferta ou leilão pendente pra esse jogador?
      if(this.ofertasRecebidas.some(o=>o.pid===p.pid) || this.leilaoDe(p.pid) || (this.leiloes||[]).some(l=>l.pid===p.pid)) return;
      // 35% de chance por rodada de alguém se interessar
      if(Math.random()>0.35) return;
      // escolhe um comprador com caixa suficiente
      const vm=this.valorMercadoReais(p);
      const candidatos=this.teams.map((t,i)=>({t,i})).filter(o=>o.i!==this.myTeam && (o.t.saldo||0)>vm*0.8);
      if(!candidatos.length) return;
      // vários clubes interessados → leilão
      if(candidatos.length>=2 && Math.random()<this.CHANCE_LEILAO){ this.abrirLeilao(p, candidatos, vm); return; }
      const c=candidatos[Math.floor(Math.random()*candidatos.length)];
      // oferta entre 75% e 115% do valor
      const ps=this.passoValor(vm), oferta=Math.round(vm*(0.75+Math.random()*0.4)/ps)*ps;
      this.ofertasRecebidas.push({pid:p.pid, nome:p.nome, de:c.i, deNome:c.t.nome, valor:oferta, rodada:this.rodada});
    });
  },
  // aceitar/recusar oferta recebida pelo meu jogador
  responderOferta(pid, aceitar){
    const idx=(this.ofertasRecebidas||[]).findIndex(o=>o.pid===pid);
    if(idx<0) return {ok:false,msg:'Oferta não encontrada.'};
    const o=this.ofertasRecebidas[idx];
    this.ofertasRecebidas.splice(idx,1);
    if(!aceitar) return {ok:true,msg:'Oferta recusada.'};
    return this.executarTransferencia(pid, o.de, o.valor);
  },

  // extrato financeiro do meu time (últimos lançamentos)
  addExtrato(desc, valor){
    if(!this.extrato) this.extrato=[];
    this.extrato.unshift({rodada:this.rodada, desc, valor, saldo:this.teams[this.myTeam]?.saldo||0});
    if(this.extrato.length>30) this.extrato.length=30;
  },

  // avança N dias: +2 energia/dia, reduz lesões
  avancarDias(n){
    this.dia+=n;
    this.teams.forEach(t=>t.players.forEach(p=>{
      p.energia=Math.min(100, p.energia + 2*n);
      if(p.lesionado){ p.lesionado=Math.max(0, p.lesionado-n); if(p.lesionado<=0) delete p.lesionado; }
    }));
  },

  fecharRodada(){
    this.liveState=null;
    this.squadView=this.myTeam;      // volta pro meu time
    const baixas=this.baixas||[]; this.baixas=[];
    this.renderShell();
    // demissão tem prioridade: abre a tela e não segue pra escalação
    if(this._demissaoPendente){ this._demissaoPendente=false; this.abrirDemissao(); return; }
    // fluxo Brasfoot: depois de fechar o resultado, cai na Escalação
    if(!this.tempEncerrada) this.showTab('escala');
    // avisos pós-rodada em FILA (um de cada vez): desfalques → propostas novas
    if(baixas.length){
      const t=this.teams[this.myTeam];
      this.modalFLK({fila:true, titulo:'⚠️ Desfalques', corpoHTML:this.cartaoDecisao({
          topo:{escudo:this.escudoHTML(t,40), nome:this.esc(t.nome), sub:`Para a rodada ${this.rodada+1}`},
          destaque:{rotulo:'Fora da próxima rodada', titulo:`${baixas.length} jogador${baixas.length>1?'es':''}`, desc:'Eles saíram da escalação automaticamente.', tom:'alerta'},
          lista:baixas.map(b=>({a:this.esc(b.nome), b:String(b.motivo||'').replace(/^[^\s]+\s/,'')})),
        }),
        botoes:[{txt:'Ver escalação', tipo:'primary', onClick:()=>{ this.showTab('escala'); }}]});
    }
    if(this._coletivaPendente){ this._coletivaPendente=false; this.abrirColetiva(); }
    this.checarReuniao();
    if(this._ultimatoCumprido){ this._ultimatoCumprido=false;
      this.avisoFLK('✅ Prazo cumprido','A diretoria viu a reação do time e renovou a confiança no seu trabalho.','var(--lemon)',{fila:true}); }
    if(this._premiosFase && this._premiosFase.length){
      const pr=this._premiosFase; this._premiosFase=[];
      this.modalFLK({fila:true, titulo:'💰 Premiação por fase', corpoHTML:this.cartaoDecisao({
          destaque:{rotulo:'Caiu no caixa', titulo:'+'+this.fmtReais(pr.reduce((a,x)=>a+x.v,0)), desc:'A CBF paga por cada fase que você avança no mata-mata.'},
          lista:pr.map(x=>({a:this.esc(x.txt), b:'+'+this.fmtReais(x.v)}))}),
        botoes:[{txt:'Boa!', tipo:'primary'}]});
    }
    if(this._eliminacaoPendente){ this._eliminacaoPendente=false; this.abrirEliminacao(); }
    this.avisarPropostasNovas();
    this.avisarLeiloes();
    // recado do presidente fecha a fila e leva pra Formação (não no 1º jogo do tutorial)
    if(!this.tempEncerrada && !this.demitido && !this._demissaoPendente && !this._simulandoResto && this.garantirOpcoes().recado && Tutorial.estado()!=='jogo1') this.abrirRecadoPresidente();
    // tutorial só depois que o jogador respondeu tudo
    this.aposFila(()=>{ if(!this.tempEncerrada) Tutorial.aoFecharRodada(); });
  },

  descansar(){
    this.avancarDias(1);
    this.renderShell();
  },

  // deltas: opcional {i: {pts,gp,gc,live:true}} para pontuação provisória ao vivo
  // grupo (array de índices) a que o time pertence; null se não há grupos
  grupoDe(ti){
    if(!this.grupos) return null;
    return this.grupos.find(g=>g.includes(ti))||null;
  },
  indiceDoGrupo(ti){
    if(!this.grupos) return -1;
    return this.grupos.findIndex(g=>g.includes(ti));
  },
  // índice do grupo de um time DENTRO de uma liga qualquer (não só a ativa)
  grupoDeNaLiga(liga, ti){
    if(!liga||!liga.grupos) return -1;
    return liga.grupos.findIndex(g=>g.includes(ti));
  },
  classificacao(deltas){
    const meuGrupo=this.grupoDe(this.myTeam);
    // sem grupos (pontos corridos A/B/C): restringe à divisão ATIVA, não a todos os
    // times carregados. this.stats é esparso sobre TODOS os times (156), então sem
    // esse filtro a tabela listaria o mundo inteiro na Série do usuário.
    const idxAtiva=this._ligaAtiva&&this._ligaAtiva.indices;
    const base=meuGrupo
      ? this.stats.filter(s=>meuGrupo.includes(s.i))
      : (idxAtiva ? this.stats.filter(s=>idxAtiva.includes(s.i)) : this.stats);
    const merged=base.map(s=>{
      const d=deltas&&deltas[s.i];
      if(!d) return {...s, live:false};
      return {...s, pts:s.pts+d.pts, gp:s.gp+d.gp, gc:s.gc+d.gc, live:true};
    });
    return merged.sort((a,b)=>
      b.pts-a.pts||(b.gp-b.gc)-(a.gp-a.gc)||b.gp-a.gp||
      this.teams[a.i].nome.localeCompare(this.teams[b.i].nome));
  },

  // calcula os pontos/saldo provisórios da rodada em andamento
  deltasAoVivo(){
    const L=this.liveState; if(!L) return null;
    // mata-mata não mexe na tabela de pontos (encerrarRodada ignora) — somar os gols
    // ao vivo aqui bagunçava a classificação final do grupo na tela (07/10/2026)
    if(this.fase==='ko') return null;
    const d={};
    L.sims.forEach(s=>{
      const ph = s.gc>s.gf?3:s.gc===s.gf?1:0, pa = s.gf>s.gc?3:s.gc===s.gf?1:0;
      d[s.h]={pts:ph, gp:s.gc, gc:s.gf};
      d[s.a]={pts:pa, gp:s.gf, gc:s.gc};
    });
    return d;
  },

  /* ============ SUBSTITUIÇÕES AO VIVO ============ */
  // acha o sim do meu time na rodada atual
  meuSim(){ return this.liveState?.sims.find(s=>s.h===this.myTeam||s.a===this.myTeam); },
  meuLado(s){ return s.h===this.myTeam?'H':'A'; },

  // pausa manual pra substituir (durante o jogo, consome 1 parada se fizer troca)
  pausarParaSub(){
    const L=this.liveState; if(!L||L.done||L.fase==='intervalo') return;
    const s=this.meuSim(); if(!s) return;
    const sub = this.meuLado(s)==='H'?s.subH:s.subA;
    if(sub.feitas>=5){ this.flashAviso('Já usou as 5 substituições'); return; }
    if(sub.paradas>=3){ this.flashAviso('Já usou as 3 paradas'); return; }
    clearInterval(L.timer); L.paused=true; L.subOpen=true;
    this.abrirSubs('parada');
  },

  // intervalo: abre a tela de subs automaticamente (parada NÃO conta)
  abrirIntervalo(){
    const L=this.liveState;
    L.subOpen=true;
    this.atualizarPlacaresAoVivo();
    this.renderArena();
    this.abrirSubs('intervalo');
  },

  // monta a tela de substituição (overlay in-flow)
  abrirSubs(contexto){
    const L=this.liveState; const s=this.meuSim(); if(!s){ this.retomarJogo(); return; }
    const lado=this.meuLado(s);
    const campo = lado==='H'?s.campoH:s.campoA;
    const slots = lado==='H'?s.slotsH:s.slotsA;
    const sub = lado==='H'?s.subH:s.subA;
    const team=this.teams[this.myTeam];
    const numsCampo=new Set(campo.map(p=>p.numero));
    const banco=Motor.disp(team).filter(p=>!numsCampo.has(p.numero)&&!p.lesionado&&!(p.suspenso>0));

    L._subCtx={contexto, saiSel:null, entraSel:null, pendentes:[]};
    this.renderSubsOverlay();
  },

  renderSubsOverlay(){
    const L=this.liveState; const s=this.meuSim(); const lado=this.meuLado(s);
    const campo=lado==='H'?s.campoH:s.campoA;
    const slots=lado==='H'?s.slotsH:s.slotsA;
    const sub=lado==='H'?s.subH:s.subA;
    const team=this.teams[this.myTeam];
    const ctx=L._subCtx;
    const numsCampo=new Set(campo.map(p=>p.numero));
    const pendEntra=new Set(ctx.pendentes.map(p=>p.entra.numero));
    const pendSai=new Set(ctx.pendentes.map(p=>p.sai.numero));
    const banco=this.bancoDe(this.myTeam).filter(p=>!numsCampo.has(p.numero)&&!pendEntra.has(p.numero));

    const restam=5-sub.feitas-ctx.pendentes.length;
    const paradasRestam=ctx.contexto==='intervalo'?3-sub.paradas:3-sub.paradas-(ctx.pendentes.length?1:0);

    // linha de jogador (titular ou reserva)
    const linha=(p,idx,tipo)=>{
      const rend = tipo==='tit'? Math.round(Motor.forcaAtual(p,slots[idx])) : Math.round(Motor.rendimento(p));
      const low=p.energia<40;
      const sel = tipo==='tit'? ctx.saiSel===idx : ctx.entraSel===p.numero;
      const pend = tipo==='tit' && pendSai.has(p.numero);
      const attr = tipo==='tit'? `data-sai="${idx}"` : `data-entra="${p.numero}"`;
      return `<div class="sub-row ${sel?'sel':''} ${pend?'pend':''}" ${attr}>
        ${(()=>{ const pp=(tipo==='tit'&&slots[idx])?slots[idx]:Motor.melhorGeral(p).pos;
          return `<span class="pos-tag pos-${pp}">${pp}</span>`; })()}
        <span class="sub-nome">${p.nome}${pend?' <span class="pend-tag">↓ saindo</span>':''}</span>
        <span class="sub-stat"><span class="sub-k">FOR</span><b>${p.forca}</b></span>
        <span class="sub-stat"><span class="sub-k">ENE</span><b style="color:${low?'var(--loss)':'var(--lemon)'}">${Math.round(p.energia)}</b></span>
        <span class="sub-stat"><span class="sub-k">ATUAL</span><b class="rd">${rend}</b></span>
      </div>`;
    };

    let ov=document.getElementById('subsOverlay');
    if(!ov){ ov=document.createElement('div'); ov.id='subsOverlay'; document.querySelector('.wrap').appendChild(ov); }
    ov.innerHTML=`
      <div class="subs-bg"><div class="subs-box">
        <div class="subs-head">
          <div class="subs-title">${ctx.contexto==='intervalo'?'INTERVALO':'PARADA TÉCNICA'} <span class="lbl">${team.abrev} • ${s.gc} × ${s.gf} • ${L.min}'</span></div>
          <div class="subs-meta">Substituições restantes <b>${restam}</b> · Paradas restantes <b>${paradasRestam}</b>${ctx.contexto==='intervalo'?' · <span style="color:var(--lemon)">o intervalo não gasta parada</span>':''}</div>
        </div>

        <div class="subs-section">
          <div class="subs-h">Titulares em campo <span class="subs-hint">clique em quem vai sair</span></div>
          <div class="subs-list">${campo.map((p,idx)=>linha(p,idx,'tit')).join('')}</div>
        </div>

        <div class="subs-divider"><span>⇄ reservas</span></div>

        <div class="subs-section">
          <div class="subs-h">Banco <span class="subs-hint">clique em quem vai entrar</span></div>
          <div class="subs-list">${banco.length?banco.sort((a,b)=>Motor.rendimento(b)-Motor.rendimento(a)).map(p=>linha(p,null,'res')).join(''):'<div class="empty">Sem reservas disponíveis</div>'}</div>
        </div>

        ${ctx.pendentes.length?`<div class="subs-pend">Trocas confirmadas: ${ctx.pendentes.map(p=>`${p.sai.nome} ⇄ ${p.entra.nome}`).join(' · ')}</div>`:''}
        <div class="subs-foot">
          <button class="btn sm" id="subAdd" ${ctx.saiSel==null||ctx.entraSel==null||restam<=0?'disabled':''}>+ Confirmar troca</button>
          <button class="btn primary sm" id="subDone">${ctx.pendentes.length?`Aplicar ${ctx.pendentes.length} e ${L.fase==='intervalo'?'iniciar 2º tempo':'voltar'}`:(L.fase==='intervalo'?'Iniciar 2º tempo ▶':'Voltar ao jogo ▶')}</button>
        </div>
      </div></div>`;

    ov.querySelectorAll('[data-sai]').forEach(b=>b.onclick=()=>{ ctx.saiSel=+b.dataset.sai; this.renderSubsOverlay(); });
    ov.querySelectorAll('[data-entra]').forEach(b=>b.onclick=()=>{ ctx.entraSel=+b.dataset.entra; this.renderSubsOverlay(); });
    document.getElementById('subAdd').onclick=()=>this.addTroca();
    document.getElementById('subDone').onclick=()=>this.aplicarSubs();
  },

  addTroca(){
    const L=this.liveState, ctx=L._subCtx, s=this.meuSim(), lado=this.meuLado(s);
    const campo=lado==='H'?s.campoH:s.campoA;
    const team=this.teams[this.myTeam];
    const sai=campo[ctx.saiSel];
    const entra=team.players.find(p=>p.numero===ctx.entraSel);
    if(!sai||!entra) return;
    ctx.pendentes.push({saiIdx:ctx.saiSel, sai, entra});
    ctx.saiSel=null; ctx.entraSel=null;
    this.renderSubsOverlay();
  },

  aplicarSubs(){
    const L=this.liveState, ctx=L._subCtx, s=this.meuSim(), lado=this.meuLado(s);
    const campo=lado==='H'?s.campoH:s.campoA;
    const sub=lado==='H'?s.subH:s.subA;
    // aplica todas as trocas pendentes
    ctx.pendentes.forEach(({saiIdx,entra})=>{
      const sai=campo[saiIdx];
      this.registrarSaida(s, campo, sai);
      // Fase 0: o reserva assume o SLOT TÁTICO de quem saiu (posição + role),
      // não a posição natural dele — preserva a força tática do time.
      campo[saiIdx]={ref:entra, forca:entra.forca, energia:entra.energia,
                     posicao:sai.posicao, role:sai.role, nome:entra.nome, numero:entra.numero,
                     _entrou:L.min,
                     _minutos:Math.max(1,90-L.min)};   // A1: minutos que o reserva vai jogar
      sub.feitas++;
      (lado==='H'?s.jogaramH:s.jogaramA).add(entra.numero);
      s.evs.push({m:L.min,tipo:'sub',time:lado==='H'?'casa':'fora',quem:entra.nome});
    });
    // parada só conta se foi "parada técnica" (não intervalo) E houve troca
    if(ctx.contexto==='parada' && ctx.pendentes.length>0) sub.paradas++;
    document.getElementById('subsOverlay')?.remove();
    L._subCtx=null;
    this.retomarJogo();
  },

  retomarJogo(){
    const L=this.liveState; if(!L) return;
    document.getElementById('subsOverlay')?.remove();
    L.paused=false; L.subOpen=false;
    if(L.fase==='intervalo'){ L.fase='2T'; Som.tocar('apito'); Som.ambiente(true); }
    this.renderArena();
    if(!L.done && L.min<90) this.rodarRelogio();
  },

  flashAviso(msg){
    const b=document.getElementById('btnSub'); if(!b) return;
    const old=b.textContent; b.textContent=msg;
    setTimeout(()=>{ if(b)b.textContent=old; }, 1400);
  },

  /* ============ RENDER ============ */
  // D3: cada parte desenha isolada — uma aba que falha vira cartão de erro e as outras seguem
  ABAS_RENDER:{renderArena:'arena', renderEscala:'escala', renderElenco:'elenco', renderCompeticoes:'competicoes', renderMercado:'mercado', renderFinancas:'financas', renderDados:'dados'},
  renderShell(){
    try{ this.renderCabecalho(); }catch(e){ this.falhaTela(null,e); }
    for(const k in this.ABAS_RENDER){
      // Mercado varre ~3 mil jogadores (~300 ms): só desenha quando a aba está aberta
      if(k==='renderMercado'){ const tm=document.getElementById('tab-mercado'); if(tm && tm.classList.contains('hidden')){ this._mercadoSujo=true; continue; } }
      try{ this[k](); }catch(e){ this.falhaTela(this.ABAS_RENDER[k],e,k); }
    }
  },
  falhaTela(aba, e, fn){
    Erros.registrar(e, 'tela '+(aba||'cabeçalho'));
    const el=aba && document.getElementById('tab-'+aba);
    if(el){ el.innerHTML=Erros.cartaoTela(aba);
      const r=el.querySelector('[data-erro-retry]'); if(r) r.onclick=()=>{ try{ this[fn](); }catch(e2){ this.falhaTela(aba,e2,fn); } };
      const m=el.querySelector('[data-erro-menu]'); if(m) m.onclick=()=>this.irMenuPrincipal(); }
    if(e && typeof e==='object') e._mostrado=true;
    setTimeout(()=>{ throw e; });   // continua visível no console (e nos harnesses)
  },

  async irMenuPrincipal(){
    if(this.liveState && this.liveState.playing){ this.avisoFLK('Partida em andamento','Termine a rodada antes de sair.'); return; }
    try{ await this.salvarSupabase(true); }catch(e){}
    Menu.mostrar(); Menu.telaMenu();
  },

  // D1: estado vazio de jogador (nunca "Conecte o Supabase"): leva de volta ao menu
  vazioHTML(){
    return `<div class="empty">Nenhuma carreira aberta no momento.
      <div style="margin-top:12px"><button class="btn primary sm" onclick="Menu.iniciar()">Ir para o menu</button></div></div>`;
  },

  /* ---------- §6.2: cabeçalho do clube + menu lateral + ação principal ---------- */
  DIAS_SEMANA:['DOM','SEG','TER','QUA','QUI','SEX','SAB'],
  diaSemana(dia){ return this.DIAS_SEMANA[((dia||1)-1)%7]; },
  formaHTML(res){
    const r=Array.isArray(res)?res:[];
    if(!r.length) return `<span class="forma-vde"><span class="vazio">sem jogos</span></span>`;
    return `<span class="forma-vde" title="Últimos ${r.length} jogos (mais antigo → mais recente)">${
      r.map(x=>`<span class="${x}">${({v:'V',e:'E',d:'D'})[x]}</span>`).join('')}</span>`;
  },
  renderCabecalho(){
    const head=document.getElementById('clubeHead'), side=document.getElementById('sideClube');
    const t=this.teams[this.myTeam];
    if(!t){ if(head) head.innerHTML=''; if(side) side.innerHTML=''; this.atualizarAcao(); return; }
    const total=(this.fixtures||[]).length;
    if(side) side.innerHTML=`${this.escudoHTML(t,36)}<div class="side-clube-txt">
        <div class="side-clube-nm">${this.esc(t.nome)}</div>
        <div class="side-clube-sub">Série ${this.divisao} · Temporada ${this.temporada}</div></div>`;
    if(head) head.innerHTML=`
      <span class="ch-esc">${this.escudoHTML(t,56)}</span>
      <div class="ch-id">
        <div class="ch-nome">${this.esc(t.nome)}</div>
        <div class="ch-meta"><span>Treinador <b>${this.esc(this.nomeTreinador())}</b></span><span>·</span><span>🇧🇷 Brasil</span><span>·</span>
          <span>Série ${this.divisao}</span>
          <span class="ch-pill">${this.diaSemana(this.dia)} · dia ${this.dia}</span>
          <span class="ch-pill">Rodada ${Math.min(this.rodada+1,total||1)}/${total||'–'}</span>
          <span class="ch-pill">Temp. ${this.temporada}</span></div>
      </div>
      <div class="ch-right">
        <div class="ch-kpi"><small>Em caixa</small><b>${this.fmtReais(t.saldo||0)}</b></div>
        <div class="ch-kpi"><small>Forma</small>${this.formaHTML(t._forma5)}</div>
        ${(()=>{ const e=this.estadoTorcida(); return `<div class="ch-kpi" title="Humor da torcida: enche ou esvazia o estádio (bilheteria)"><small>Torcida</small><b style="color:${e.cor}">${e.ic} ${Math.round(this.humorTorcida())}</b></div>`; })()}
        <button class="btn sm primary" id="btnSalvarHead">💾 Salvar</button>
      </div>`;
    const bs=document.getElementById('btnSalvarHead'); if(bs) bs.onclick=()=>this.salvarSupabase(false);
    this.atualizarAcao();
  },
  // botão flutuante de ação principal (celular): Jogar / Ver resultado / Pódio
  atualizarAcao(){
    const f=document.getElementById('fabAcao'); if(!f) return;
    if(!this.teams.length){ f.hidden=true; return; }
    const L=this.liveState, acabou=this.rodada>=(this.fixtures||[]).length;
    if(L && L.playing){ f.hidden=false; f.textContent='⏱ Ao vivo'; f.onclick=()=>this.showTab('arena'); }
    else if(L && L.done){ f.hidden=false; f.textContent='✓ Resultado'; f.onclick=()=>this.showTab('arena'); }
    else if(acabou){ f.hidden=false; f.textContent='🏆 Temporada'; f.onclick=()=>this.showTab('arena'); }
    else { f.hidden=false; f.textContent=`▶ Jogar R${this.rodada+1}`; f.onclick=()=>this.jogarRodada(); }
  },

  showTab(name){
    document.querySelectorAll('#tabs [data-tab], #bottomBar [data-tab]').forEach(b=>
      b.classList.toggle('active', b.dataset.tab===name));
    const ms=document.getElementById('maisSheet'); if(ms) ms.classList.add('hidden');
    this.atualizarAcao();
    ['arena','escala','elenco','competicoes','mercado','financas','ranking','dados'].forEach(t=>
      document.getElementById('tab-'+t).classList.toggle('hidden', t!==name));
    if(name==='ranking') this.renderRanking();   // C3: carrega a tabela pública sob demanda
    if(name==='mercado' && this._mercadoSujo){ this._mercadoSujo=false; try{ this.renderMercado(); }catch(e){ this.falhaTela('mercado',e,'renderMercado'); } }
  },

  // HTML da tabela de classificação (aceita deltas ao vivo p/ reordenar)
  tabelaHTML(deltas){
    const ordem=this.classificacao(deltas);
    const n=ordem.length;
    return `<table><thead><tr>
        <th class="l">#</th><th class="l">Time</th>
        <th>P</th><th>J</th><th>V</th><th>E</th><th>D</th><th>SG</th>
      </tr></thead><tbody>${ordem.map((s,idx)=>{
        const t=this.teams[s.i],sg=s.gp-s.gc,me=s.i===this.myTeam;
        const z=idx<4?'zona-g':idx>=n-4?'zona-r':'';
        const jogaAgora=s.live;
        return `<tr class="${me?'me':''} ${jogaAgora?'jogando':''}" data-team="${s.i}">
          <td class="l pos ${z}">${idx+1}</td>
          <td class="l"><span class="abrev">${t.abrev}</span>${t.nome}${jogaAgora?' <span class="live-dot">●</span>':''}</td>
          <td class="pts">${s.pts}</td><td>${s.j}</td><td>${s.v}</td>
          <td>${s.e}</td><td>${s.d}</td>
          <td style="color:${sg>0?'var(--lemon)':sg<0?'var(--loss)':'var(--gray)'}">${sg>0?'+':''}${sg}</td>
        </tr>`;}).join('')}</tbody></table>`;
  },

  renderArena(){
    const el=document.getElementById('tab-arena');
    if(!this.teams.length){ el.innerHTML=this.vazioHTML(); return; }
    const live=!!this.liveState, L=this.liveState;
    const acabou=this.rodada>=this.fixtures.length;

    // ---- TOPO: botões (ou controles da rodada ao vivo) ----
    const topo = live ? `
      <div class="live-head" style="margin-bottom:18px">
        <div class="live-title">Rodada ${L.done?this.rodada:this.rodada+1} <span class="lbl">${L.done?'encerrada':'ao vivo'}</span></div>
        <div class="live-clockbox">
          <div class="live-progwrap"><div class="live-prog" id="liveProg"></div></div>
          <div class="live-clock" id="liveClock">0'</div>
        </div>
        <div class="btn-row">${L.done
          ? `<button class="btn primary sm" id="btnFechar">Fechar</button>`
          : `${this.meuSim()?`<button class="btn sm" id="btnSub">⇄ Substituir</button>`:''}<button class="btn sm" id="btnPular">Pular ⏩</button>`}</div>
      </div>`
    : `
      <div class="btn-row" style="margin-bottom:18px">
        ${acabou
          ? `<button class="btn primary" id="btnPodio">🏆 Ver pódio da temporada</button>
             <button class="btn sm" id="btnNovaTemp">Nova temporada</button>`
          : `<button class="btn primary" id="btnRodada">▶ Jogar rodada ${this.rodada+1}</button>
             <button class="btn sm" id="btnDescansar">＋1 dia</button>`}
        <button class="btn sm" id="btnSalvarArena">💾 Salvar</button>
        <span id="saveHint" style="font-family:'Space Mono';font-size:11px;color:var(--lemon)"></span>
        <div style="margin-left:auto; font-family:'Space Mono'; font-weight:700; font-size:11px; color:var(--gray)">
          Temporada ${this.temporada||1} • META: G4 = Liberta</div>
      </div>`;

    // ---- DIREITA: última rodada (normal) OU partidas ao vivo ----
    const direita = live ? `
      <div class="panel">
        <div class="ptitle">Rodada ao vivo <span class="lbl" id="liveLbl">rodada ${L.done?this.rodada:this.rodada+1}</span></div>
        <div class="live-list">${L.jogos.map(([h,a],i)=>({h,a,i}))
          .sort((x,y)=>{ const mx=(x.h===this.myTeam||x.a===this.myTeam)?0:1, my=(y.h===this.myTeam||y.a===this.myTeam)?0:1; return mx-my; })
          .map(({h,a,i})=>{
          const th=this.teams[h], ta=this.teams[a], me=h===this.myTeam||a===this.myTeam;
          return `<div class="live-match ${me?'me':''}" id="live-${i}">
            <div class="lm-teams">
              <span class="lm-home"><span class="abrev">${th.abrev}</span>${th.nome}</span>
              <span class="lm-score"><b class="lsc-h">0</b><span class="lsc-x">×</span><b class="lsc-a">0</b></span>
              <span class="lm-away">${ta.nome} <span class="abrev">${ta.abrev}</span></span>
            </div>
            <div class="lev"></div>
          </div>`;}).join('')}</div>
      </div>`
    : `
      <div class="panel">
        <div class="ptitle">Última rodada <span class="lbl">${this.rodada?'rodada '+this.rodada:'—'}</span></div>
        ${(()=>{ if(!this.resultados.length) return '<div class="empty">Bora! Clique em JOGAR RODADA.</div>';
          const meuG=(this.fase==='grupos' && Array.isArray(this.grupos))?this.grupos.find(g=>g.includes(this.myTeam)):null;
          const doMeu=r=>!meuG || (meuG.includes(r.h)&&meuG.includes(r.a));
          const todos=!!this._arenaTodos, lista=[...this.resultados].filter(r=>todos||doMeu(r))
            .sort((x,y)=>{ const mx=(x.h===this.myTeam||x.a===this.myTeam)?0:1, my=(y.h===this.myTeam||y.a===this.myTeam)?0:1; return mx-my; });
          const escondidos=this.resultados.length-this.resultados.filter(doMeu).length;
          return `<div id="resultados">${lista.map(r=>{
            const th=this.teams[r.h],ta=this.teams[r.a],me=r.h===this.myTeam||r.a===this.myTeam;
            const hc=r.gc>r.gf?'w':r.gc<r.gf?'l':'',ac=r.gf>r.gc?'w':r.gf<r.gc?'l':'';
            return `<div class="match ${me?'me':''}">
              <span class="home ${hc}">${th.nome} <span class="abrev">${th.abrev}</span></span>
              <span class="score">${r.gc}-${r.gf}</span>
              <span class="away ${ac}"><span class="abrev">${ta.abrev}</span> ${ta.nome}</span>
            </div>`;}).join('')}</div>
            ${escondidos?`<button class="btn sm arena-todos" id="btnArenaTodos">${todos?'Só o meu grupo':`Ver todos os jogos (+${escondidos})`}</button>`:''}`; })()}
      </div>`;

    // ---- seletor de série/grupo do PLACAR GERAL (visualização; não muda o que é jogado) ----
    const NOMES={A:'Série A',B:'Série B',C:'Série C',D:'Série D'};
    const seriesDisp=Object.keys(this.ligas||{}).sort();
    if(!this.arenaSerie || !this.ligas[this.arenaSerie]) this.arenaSerie=this.divisao;
    const aSerie=this.arenaSerie;
    const aLiga=this.ligas[aSerie];
    const aGrupos = aLiga && aLiga.formato.tipo==='grupos' && aLiga.grupos;
    if(aGrupos){
      const meuG=this.grupoDeNaLiga(aLiga, this.myTeam);
      if(this.arenaGrupoD==null || this.arenaGrupoD<0 || this.arenaGrupoD>=aLiga.grupos.length)
        this.arenaGrupoD = meuG>=0 ? meuG : 0;
    }
    const ehMinha = aSerie===this.divisao;
    const filtroSeries = seriesDisp.map(d=>
      `<button class="cmp-serie sm ${d===aSerie?'on':''} ${d===this.divisao?'minha':''}" data-aserie="${d}">${NOMES[d]||d}${d===this.divisao?' <span class="cmp-vc">você</span>':''}</button>`
    ).join('');
    const filtroGrupo = aGrupos
      ? `<select id="arenaGrupoSel" class="arena-grpsel">${aLiga.grupos.map((g,gi)=>{
          const eu=g.includes(this.myTeam)?' • seu grupo':'';
          return `<option value="${gi}" ${gi===this.arenaGrupoD?'selected':''}>Grupo ${gi+1}${eu}</option>`;
        }).join('')}</select>`
      : '';
    // tabela exibida: se for a MINHA série (e grupo do meu time), usa a ao vivo; senão, estática da liga
    const tabelaExibida = (()=>{
      if(ehMinha && (!aGrupos || this.arenaGrupoD===this.grupoDeNaLiga(aLiga, this.myTeam)))
        return this.tabelaHTML((live && !L.done)?this.deltasAoVivo():null);
      return this.tabelaSerieHTML(aSerie, aGrupos?this.arenaGrupoD:null);
    })();

    el.innerHTML=`${topo}
      ${live&&this.meuSim()?'<div class="panel mj" id="meuJogo"></div>':''}
      ${!live?this.proximoJogoHTML():''}
      <div class="grid-2">
        <div class="panel">
          <div class="ptitle-row">
            <div class="ptitle">Placar geral <span class="lbl">${live&&!L.done&&ehMinha?'ao vivo':(NOMES[aSerie]||'Liga')}</span></div>
          </div>
          <div class="arena-filtro">
            <div class="arena-series">${filtroSeries}</div>
            ${filtroGrupo?`<div class="arena-sub"><label>Grupo</label>${filtroGrupo}</div>`:''}
          </div>
          <div id="tabelaBox">${tabelaExibida}</div>
        </div>
        ${direita}
      </div>`;

    el.querySelectorAll('[data-aserie]').forEach(b=>b.onclick=()=>{
      this.arenaSerie=b.dataset.aserie; this.arenaGrupoD=null; this.renderArena();
    });
    const ags=document.getElementById('arenaGrupoSel');
    if(ags) ags.onchange=()=>{ this.arenaGrupoD=+ags.value; this.renderArena(); };

    if(live){
      if(L.done){ const b=document.getElementById('btnFechar'); if(b)b.onclick=()=>this.fecharRodada(); }
      else {
        const bp=document.getElementById('btnPular'); if(bp)bp.onclick=()=>this.pularRodada();
        const bs=document.getElementById('btnSub'); if(bs)bs.onclick=()=>this.pausarParaSub();
      }
      this.atualizarPlacaresAoVivo();
    } else {
      const br=document.getElementById('btnRodada'); if(br)br.onclick=()=>this.jogarRodada();
      const bd=document.getElementById('btnDescansar'); if(bd)bd.onclick=()=>this.descansar();
      const bsv=document.getElementById('btnSalvarArena'); if(bsv)bsv.onclick=()=>this.salvarSupabase(false);
      const bp=document.getElementById('btnPodio'); if(bp)bp.onclick=()=>this.abrirPodio();
      const bnt=document.getElementById('btnNovaTemp'); if(bnt)bnt.onclick=()=>this.abrirDiagnostico();
      const bat=document.getElementById('btnArenaTodos'); if(bat) bat.onclick=()=>{ this._arenaTodos=!this._arenaTodos; this.renderArena(); };
    }
  },

  // Arena fora do jogo: cartão "Próximo jogo" (mando, posição, forma, força) + seu último resultado
  proximoJogoHTML(){
    const eu=this.myTeam, par=(this.fixtures[this.rodada]||[]).find(([h,a])=>h===eu||a===eu);
    const ult=(this.resultados||[]).find(r=>r.h===eu||r.a===eu);
    const ordem=this.classificacao()||[], pos=i=>{ const k=ordem.findIndex(o=>o.i===i); return k<0?'–':(k+1)+'º'; };
    const lado=(i,rot)=>{ const t=this.teams[i]; return `<div class="pj-time ${i===eu?'eu':''}">${this.escudoHTML(t,46)}<b>${this.esc(t.nome)}</b>
      <small>${rot} · ${pos(i)} · força ${Math.round(this.forcaDoTime(i))}</small>${this.formaHTML(t._forma5)}</div>`; };
    const ultHTML=ult?(()=>{ const meuG=ult.h===eu?ult.gc:ult.gf, advG=ult.h===eu?ult.gf:ult.gc, adv=ult.h===eu?ult.a:ult.h, r=meuG>advG?'v':meuG<advG?'d':'e';
      return `<div class="pj-ult ${r}"><small>Último jogo</small><b>${({v:'Vitória',e:'Empate',d:'Derrota'})[r]} ${meuG}×${advG}</b><span>vs ${this.esc(this.teams[adv].nome)}</span></div>`; })():'';
    if(!par) return `<div class="panel pj">${ultHTML}<div class="pj-vazio">${this.rodada>=this.fixtures.length?'Temporada encerrada — veja o pódio e comece a próxima.':'Sem jogo seu nesta rodada.'}</div></div>`;
    const [h,a]=par;
    return `<div class="panel pj"><div class="pj-rot">Próximo jogo · rodada ${this.rodada+1}</div>
      <div class="pj-conf">${lado(h,'Casa')}<div class="pj-x">×</div>${lado(a,'Fora')}</div>${ultHTML}</div>`;
  },

  // tabela de QUALQUER série/grupo (estática — sem deltas ao vivo). Destaca meu time.
  tabelaSerieHTML(serie, grupoIdx){
    const liga=this.ligas&&this.ligas[serie]; if(!liga) return '<div class="empty">Sem dados.</div>';
    let linhas;
    if(grupoIdx!=null && liga.grupos && liga.grupos[grupoIdx]){
      linhas=Competicao.classificarGrupo(liga.stats, liga.grupos[grupoIdx], i=>this.teams[i].nome);
    } else {
      linhas=Competicao.classificarGrupo(liga.stats, liga.indices, i=>this.teams[i].nome);
    }
    const n=linhas.length;
    const ehGrupos=liga.formato.tipo==='grupos';
    const f=liga.formato;
    return `<table><thead><tr>
        <th class="l">#</th><th class="l">Time</th>
        <th>P</th><th>J</th><th>V</th><th>E</th><th>D</th><th>SG</th>
      </tr></thead><tbody>${linhas.map((s,idx)=>{
        const t=this.teams[s.i],sg=s.gp-s.gc,me=s.i===this.myTeam;
        const z = ehGrupos ? (idx<4?'zona-g':'') : (idx<f.acessos&&serie!=='A'?'zona-g':(f.rebaixa&&idx>=n-f.rebaixa?'zona-r':''));
        return `<tr class="${me?'me':''}" data-team="${s.i}">
          <td class="l pos ${z}">${idx+1}</td>
          <td class="l"><span class="abrev">${t.abrev}</span>${t.nome}${me?' <span class="live-dot" style="background:var(--lemon)"></span>':''}</td>
          <td class="pts">${s.pts}</td><td>${s.j}</td><td>${s.v}</td>
          <td>${s.e}</td><td>${s.d}</td>
          <td style="color:${sg>0?'var(--lemon)':sg<0?'var(--loss)':'var(--gray)'}">${sg>0?'+':''}${sg}</td>
        </tr>`;}).join('')}</tbody></table>`;
  },

  fmtM(v){ return 'R$ '+(v||0).toFixed(2).replace('.',',')+' M'; },
  // seta de tendência de valor da última rodada (pista de curto prazo)
  tendenciaHTML(p){
    const d=p._valorTend||0;
    if(d>0.05) return `<span style="color:var(--lemon);font-size:11px">▲</span>`;
    if(d<-0.05) return `<span style="color:var(--loss);font-size:11px">▼</span>`;
    return `<span style="color:var(--gray2);font-size:11px">–</span>`;
  },
  // selo de "em ascensão": jovem que já subiu overall desde o início (pista de potencial, sem revelar o número)
  ascensaoHTML(p){
    if(p._ovInicialNat==null) return '';
    const atual=Motor.melhorGeral(p).ov;
    const subiu=atual-p._ovInicialNat;
    if(p.idade<=23 && subiu>=3)
      return `<div class="ficha-line"><span>Trajetória</span><b style="color:var(--lemon)">↗ Em ascensão</b></div>`;
    if(p.idade>=30 && subiu<0)
      return `<div class="ficha-line"><span>Trajetória</span><b style="color:var(--loss)">↘ Em declínio</b></div>`;
    return '';
  },
  fmtm(v){ return (v||0).toFixed(1).replace('.',',')+' m'; },
  contratoTxt(meses){ const a=Math.floor(meses/12), m=meses%12;
    if(a&&m) return `${a}a ${m}m`; if(a) return `${a} ano${a>1?'s':''}`; return `${m} meses`; },

  // escudo do time: usa a URL se houver, senão gera um SVG estilizado (iniciais + cores)
  escudoHTML(t, size){
    const s=size||22;
    if(t.escudo){
      return `<img class="escudo-img" src="${t.escudo}" alt="${t.abrev}" style="width:${s}px;height:${s}px" onerror="this.replaceWith(App.escudoFallbackEl(App.teams.find(x=>x.abrev==='${t.abrev}'),${s}))">`;
    }
    return this.escudoFallback(t, s);
  },
  escudoFallback(t, s){
    const ini=(t.abrev||'??').slice(0,3);
    const c1=t.cor1||'#333', c2=t.cor2||'#fff';
    return `<span class="escudo-fb" style="width:${s}px;height:${s}px;background:${c1};color:${c2};border-color:${c2}">${ini}</span>`;
  },
  escudoFallbackEl(t, s){ const d=document.createElement('span'); d.innerHTML=this.escudoFallback(t,s); return d.firstChild; },

  /* ====================================================================
     §6.2 PÁGINA DO CLUBE — FORMAÇÃO (desktop 2 colunas / celular empilhado)
     Esquerda: elenco (T/R, força, nota das 5 últimas, energia) + moral e cargo.
     Direita: formações + adversário/ação + semana + campo vertical de camisas.
     Troca: toque num jogador e depois em outro (celular) ou arrastar (desktop).
     ==================================================================== */
  PLACAS:['FLK! STUDIOS','CATIMBA.FC!','CAFÉ DA VÁRZEA','CHUTEIRA TORTA','RÁDIO ARQUIBANCADA','PASTEL DO ESTÁDIO'],

  // fala do presidente estável durante a rodada (memoizada por temporada/rodada/adversário)
  falaPresidenteAtual(){
    const adv=this.proximoAdversario();
    if(!adv){
      const e=this.eliminacaoSerieD();
      if(e && e.onde==='grupos') return `Ficamos em ${e.pos}º no grupo e fora do mata-mata. Agora é planejar a próxima temporada.`;
      if(e && e.acesso) return 'Caímos no mata-mata, mas o acesso está garantido. Missão cumprida!';
      if(e) return `Caímos na ${e.onde}. Dói, mas a próxima temporada começa agora.`;
      return 'Sem jogo para você nesta rodada. Aproveite para ajustar o elenco.';
    }
    const exp=this.expectativaJogo(this.myTeam, adv.ti, adv.casa);
    const chave=`${this.temporada}|${this.rodada}|${adv.ti}`;
    if(this._falaChave!==chave){ this._falaChave=chave; this._falaCache=this.falaPresidente(exp); }
    return this._falaCache;
  },

  // escala com critério alternativo: {descansados:true} pesa a energia
  escalarCom(ti, opts){
    const i=(ti==null)?this.myTeam:ti, t=this.teams[i];
    if(!opts||!opts.descansados) return this.escalarMelhor(i);
    // truque barato: escala com a força "efetiva" (overall × energia) e restaura
    const orig=Motor.overallEm;
    try{
      Motor.overallEm=function(p,pos,role){ return orig.call(Motor,p,pos,role)*(0.35+0.65*Math.max(0,Math.min(100,p.energia))/100); };
      this.escalarMelhor(i);
    } finally { Motor.overallEm=orig; }
    // role volta a ser escolhida pela força real
    const c=this.cfg[i];
    this.onzeDe(i).forEach(p=>{ const pos=c.posEscala[p.numero], roles=ROLES_POS[pos]||[];
      let bR=roles[0], bOv=-1; roles.forEach(r=>{ const ov=Motor.overallEm(p,pos,r); if(ov>bOv){bOv=ov;bR=r;} });
      if(bR) c.roleEscala[p.numero]=bR; });
  },
  // testa todas as formações e fica com a de maior força em campo
  escalar11Melhores(ti){
    const i=(ti==null)?this.myTeam:ti, c=this.cfg[i];
    const salvo={f:c.formacao, pos:{...c.posEscala}, role:{...c.roleEscala}};
    let melhor=null;
    Object.keys(LINHAS_FM).forEach(f=>{
      c.formacao=f; this.escalarMelhor(i);
      const onze=this.onzeDe(i); if(onze.length<11) return;
      const forca=Motor.forcaEmCampo(onze,this.slotsDe(i),this.rolesDe(i));
      if(!melhor||forca>melhor.forca) melhor={f,forca};
    });
    if(!melhor){ c.formacao=salvo.f; c.posEscala=salvo.pos; c.roleEscala=salvo.role; return null; }
    c.formacao=melhor.f; this.escalarMelhor(i);
    return melhor.f;
  },

  // move um jogador para uma posição/BANCO/FORA respeitando as vagas. Retorna erro ou null.
  moverJogador(i, num, novaPos){
    const c=this.cfg[i], posAtual=this.posDe(i,num);
    if(novaPos!=='BANCO' && novaPos!=='FORA'){
      const vagas=LINHAS_FM[c.formacao].flat().filter(s=>s===novaPos).length;
      const ocupados=this.onzeDe(i).filter(p=>p.numero!==num && this.posDe(i,p.numero)===novaPos).length;
      if(ocupados>=vagas) return `A formação ${c.formacao} só tem ${vagas} vaga(s) de ${novaPos}. Já está preenchida.`;
      if((posAtual==='BANCO'||posAtual==='FORA') && this.onzeDe(i).length>=11) return 'Já há 11 titulares. Mande um titular pro banco antes.';
    }
    if(novaPos==='BANCO' && posAtual!=='BANCO' && this.bancoDe(i).length>=12) return 'Banco cheio (12). Mande alguém pra Fora antes.';
    c.posEscala[num]=novaPos;
    if(novaPos!=='BANCO' && novaPos!=='FORA' && !ROLES_POS[novaPos].includes(c.roleEscala[num]))
      c.roleEscala[num]=ROLES_POS[novaPos][0];
    return null;
  },
  // troca dois jogadores de lugar (titular↔reserva, titular↔titular, titular↔fora)
  trocarJogadores(i, numA, numB){
    const t=this.teams[i], c=this.cfg[i];
    const A=t.players.find(p=>p.numero===numA), B=t.players.find(p=>p.numero===numB);
    if(!A||!B||numA===numB) return 'Jogador inválido.';
    const pA=this.posDe(i,numA), pB=this.posDe(i,numB);
    const titA=pA!=='BANCO'&&pA!=='FORA', titB=pB!=='BANCO'&&pB!=='FORA';
    if(!titA && !titB) return 'Escolha pelo menos um titular para trocar.';
    if((titB && this.indisponivel(A)) || (titA && this.indisponivel(B)))
      return `${(titB?A:B).nome} está lesionado ou suspenso e não pode entrar.`;
    const rA=c.roleEscala[numA], rB=c.roleEscala[numB];
    c.posEscala[numA]=pB; c.posEscala[numB]=pA;
    const ajustaRole=(num,pos,rOutro)=>{
      if(pos==='BANCO'||pos==='FORA'){ delete c.roleEscala[num]; return; }
      const roles=ROLES_POS[pos]||[];
      c.roleEscala[num]= roles.includes(rOutro) ? rOutro : roles[0];
    };
    ajustaRole(numA,pB,rB); ajustaRole(numB,pA,rA);
    return null;
  },
  // toque/clique num jogador: seleciona; com outro já selecionado, troca
  tocarJogador(num){
    const i=this.myTeam;
    if(this._trocaSel==null){ this._trocaSel=num; this.selPlayer=num; return this.renderEscala(); }
    if(this._trocaSel===num){ this._trocaSel=null; return this.renderEscala(); }
    const err=this.trocarJogadores(i,this._trocaSel,num);
    if(err){ this._trocaSel=num; this.selPlayer=num; this.renderEscala(); return this.avisoFLK('Troca não feita', err); }
    this._trocaSel=null; this.selPlayer=num;
    this.renderEscala();
  },

  // camisa SVG nas cores do clube, com o número
  camisaSVG(cor1, cor2, numero){
    const lum=(hex)=>{ const h=(hex||'#333').replace('#',''); const n=parseInt(h.length===3?h.split('').map(x=>x+x).join(''):h,16);
      const r=(n>>16)&255,g=(n>>8)&255,b=n&255; return (0.299*r+0.587*g+0.114*b); };
    const txt = lum(cor1)>150 ? '#111112' : '#ffffff';
    return `<svg class="fm-shirt" viewBox="0 0 64 60" aria-hidden="true">
      <path d="M20 4 L8 10 L2 24 L12 28 L14 22 L14 56 L50 56 L50 22 L52 28 L62 24 L56 10 L44 4 Q32 12 20 4 Z"
        fill="${cor1}" stroke="#000" stroke-width="2.5" stroke-linejoin="round"/>
      <path d="M2 24 L12 28 L14 22 L10 12 Z M62 24 L52 28 L50 22 L54 12 Z" fill="${cor2}" opacity=".9"/>
      <path d="M20 4 Q32 12 44 4" fill="none" stroke="${cor2}" stroke-width="3"/>
      <text x="32" y="44" text-anchor="middle" font-family="Bungee, sans-serif" font-size="20" fill="${txt}" stroke="${txt==='#ffffff'?'#000':'none'}" stroke-width=".6">${numero}</text>
    </svg>`;
  },

  renderEscala(){
    const i=this.myTeam, t=this.teams[i], c=this.cfg[i];
    const el=document.getElementById('tab-escala');
    if(!t){ el.innerHTML=this.vazioHTML(); return; }
    if(!c.formacao) c.formacao='4-3-3';
    const onze=this.onzeDe(i), banco=this.bancoDe(i);
    const forcaMedia=onze.length?Motor.forcaEmCampo(onze,this.slotsDe(i),this.rolesDe(i))/11:0;
    if(this._trocaSel!=null && !t.players.find(p=>p.numero===this._trocaSel)) this._trocaSel=null;
    const sel=this._trocaSel;
    const onzeSet=new Set(onze.map(p=>p.numero));
    const esc=s=>this.esc(s);
    const notaForma=p=>Forma.media(p._notas5);
    const corEnergia=e=>e>=70?'var(--lemon)':e>=40?'#e8c547':'var(--loss)';
    const ovAtual=(p)=>{ const pos=this.posDe(i,p.numero); return (pos==='BANCO'||pos==='FORA')? p.forca : Motor.overallEm(p,pos,this.roleDe(i,p.numero)); };

    // ---------- ELENCO (tabela) ----------
    const fil=this.elencoFiltro, srt=this.elencoSort;
    let lista=[...t.players];
    if(fil.setor) lista=lista.filter(p=>p.setorNat===fil.setor);
    const valOrd=(p)=>{ switch(srt.col){
      case 'nome': return p.nome.toLowerCase(); case 'setor': return p.setorNat||'zzz';
      case 'idade': return p.idade||0; case 'valor': return p.valor||0;
      case 'nota': return notaForma(p)??-1; case 'energia': return p.energia||0;
      default: return ovAtual(p); } };
    lista.sort((a,b)=>{ const va=valOrd(a),vb=valOrd(b); return va<vb?-srt.dir:va>vb?srt.dir:0; });
    if((srt.col==='ov'||srt.col==='forca'||!srt.col) && srt.dir===-1 && !fil.setor){
      const rank=(p)=>{ const ps=this.posDe(i,p.numero); return ps==='FORA'?2:ps==='BANCO'?1:0; };
      const ordemSlot=LINHAS_FM[c.formacao].flat();
      lista.sort((a,b)=>{ const ra=rank(a),rb=rank(b); if(ra!==rb) return ra-rb;
        if(ra===0) return ordemSlot.indexOf(this.posDe(i,a.numero))-ordemSlot.indexOf(this.posDe(i,b.numero));
        return ovAtual(b)-ovAtual(a); });
    }
    const seta=(col)=> srt.col===col?(srt.dir===-1?' ▼':' ▲'):'';
    const POSICOES=Object.keys(PESOS_POS);
    const linhasElenco=lista.map(p=>{
      const pos=this.posDe(i,p.numero), tit=onzeSet.has(p.numero), res=pos==='BANCO';
      const indisp=this.indisponivel(p), nf=notaForma(p), e=Math.round(p.energia);
      const ov=ovAtual(p);
      return `<tr class="fm-row ${sel===p.numero?'sel':''} ${indisp?'indisp':''} ${pos==='FORA'?'fora':''}" data-pnum="${p.numero}" draggable="true">
        <td><span class="tr-badge ${tit?'t':res?'r':'f'}" title="${tit?'Titular':res?'Reserva':'Fora da lista'}">${tit?'T':res?'R':'–'}</span></td>
        <td class="fm-pos">${tit?pos:(p.setorNat||'–')}</td>
        <td class="l"><a class="mk-nome-link" data-modal="${p.numero}">${esc(p.nome)}</a>${p.lesionado?` <span class="mk-les" title="Lesionado">🩹${p.lesionado}</span>`:''}${p.suspenso>0?` <span class="mk-susp" title="${esc(p._motivoSusp||'Suspenso')}">🟥${p.suspenso}</span>`:''}</td>
        <td class="fm-col-id">${p.idade||'–'}</td>
        <td><b style="color:${tit?Motor.corAdequacao(ov):'var(--white)'}">${ov}</b></td>
        <td title="${(p._notas5||[]).length?'Últimas notas: '+p._notas5.map(n=>n.toFixed(1)).join(' · '):'Ainda sem notas'}">${this.notaChip(nf)}</td>
        <td><span class="fm-ener"><span style="width:${Math.max(0,Math.min(100,e))}%;background:${corEnergia(e)}"></span></span><small>${e}%</small></td>
        <td class="fm-col-valor">${this.fmtM(p.valor)}</td>
        <td class="fm-col-posdd">${indisp?`<span class="mk-indisp">${p.lesionado?'Lesionado':'Suspenso'}</span>`
          : `<select class="mk-posdd" data-pnum="${p.numero}" aria-label="Posição de ${esc(p.nome)}">
              <option value="FORA" ${pos==='FORA'?'selected':''}>Fora</option>
              <option value="BANCO" ${res?'selected':''}>Banco</option>
              ${POSICOES.map(ps=>`<option value="${ps}" ${pos===ps?'selected':''}>${ps}</option>`).join('')}
            </select>`}</td>
      </tr>`;
    }).join('');

    // ---------- MORAL + CARGO ----------
    const morais=t.players.map(p=>Rating.moralDe(p));
    const moralMed=Math.round(morais.reduce((a,b)=>a+b,0)/Math.max(1,morais.length));
    const insat=t.players.filter(p=>Rating.moralDe(p)<40).length;
    const moralTxt=moralMed>=75?'Vestiário em festa':moralMed>=60?'Clima bom':moralMed>=45?'Clima neutro':'Vestiário tenso';
    if(this.confianca==null) this.confianca=this.CONF_INICIAL;
    const conf=Math.round(this.confianca), corte=this.corteDemissao(), humor=this.humorDiretoria();

    // ---------- ADVERSÁRIO + AÇÃO ----------
    const adv=this.proximoAdversario();
    const live=this.liveState&&this.liveState.playing, fimRod=this.liveState&&this.liveState.done;
    const acabou=this.rodada>=this.fixtures.length;
    const linhaStat=(ti)=>{ const s=this.stats[ti]||{j:0,v:0,d:0,gp:0,gc:0,pts:0};
      return `<tr${ti===i?' class="me"':''}><td class="l">${esc(this.teams[ti].nome)}</td><td>${s.j}</td><td>${s.v}</td><td>${s.d}</td><td>${s.gp}:${s.gc}</td><td><b>${s.pts}</b></td></tr>`; };
    const acao = live ? `<button class="btn primary fm-acao" data-ir-arena>⏱ Ver jogo ao vivo</button>`
      : fimRod ? `<button class="btn primary fm-acao" data-ir-arena>✓ Ver resultado</button>`
      : acabou ? `<button class="btn primary fm-acao" data-ir-arena>🏆 Ver pódio da temporada</button>`
      : `<button class="btn primary fm-acao jogar" id="btnJogarEsc">▶ Jogar rodada ${this.rodada+1}</button>`;
    const advHTML = adv ? `
        <div class="fm-adv-top"><span>Adversário</span><span>Rodada ${this.rodada+1} · ${this.diaSemana(this.dia)}</span></div>
        <div class="fm-adv-id">${this.escudoHTML(this.teams[adv.ti],40)}<div>
          <div class="fm-adv-nome">${esc(this.teams[adv.ti].nome)}</div>
          <div class="fm-adv-sub">${adv.casa?`🏠 Em casa <span class="fm-mando" title="Fator casa: a torcida mexe no seu mando (eufórica aumenta, revoltada diminui)">· mando +${Math.round(this.mandoDe(this.myTeam)*100)}% ${this.estadoTorcida().ic}</span>`:'✈️ Fora'} · Série ${this.teams[adv.ti].divisao}</div></div></div>
        <table class="fm-adv-tab"><thead><tr><th class="l"></th><th>J</th><th>V</th><th>D</th><th>GM:GS</th><th>P</th></tr></thead>
          <tbody>${linhaStat(i)}${linhaStat(adv.ti)}</tbody></table>`
      : `<div class="fm-adv-top"><span>Próximo jogo</span></div>
         <div class="fm-adv-vazio">${acabou?'Temporada encerrada.':'Seu time não joga nesta rodada.'}</div>`;

    // ---------- FORMAÇÕES ----------
    const barras=(f)=>{ const n={DEF:0,MEI:0,ATQ:0}; LINHAS_FM[f].flat().forEach(ps=>{ const s=POS_SETOR[ps]; if(n[s]!=null) n[s]++; });
      return `<span class="fm-bars"><i style="width:${n.DEF*20}%"></i><i style="width:${n.MEI*20}%"></i><i style="width:${n.ATQ*20}%"></i></span>`; };
    const formBtns=Object.keys(LINHAS_FM).map(f=>
      `<button class="fm-fbtn ${c.formacao===f?'on':''}" data-form="${f}">${f}${barras(f)}</button>`).join('');

    // ---------- SEMANA ----------
    const ini=this.dia-((this.dia-1)%7);
    const semana=[0,1,2,3,4,5,6].map(k=>{ const d=ini+k, hoje=d===this.dia;
      return `<div class="fm-dia ${hoje?'hoje':''} ${d<this.dia?'passou':''}"><small>${this.DIAS_SEMANA[k]}</small><b>${d}</b>${hoje?`<em>${adv&&!acabou?'jogo':'hoje'}</em>`:''}</div>`; }).join('');

    // ---------- CAMPO VERTICAL ----------
    const linhas=LINHAS_FM[c.formacao];
    const porPos={}; const usados=new Set();
    onze.forEach(p=>{ (porPos[this.posDe(i,p.numero)]||=[]).push(p); });
    const nL=linhas.length;
    const yDe=(li)=> li===0 ? 90 : 73 - (li-1)*(57/Math.max(1,nL-2));
    const camisas=linhas.map((linha,li)=>linha.map((pos,j)=>{
      const x=10+80*(j+0.5)/linha.length, y=yDe(li);
      const p=(porPos[pos]||[]).find(q=>!usados.has(q.numero));
      if(!p) return `<div class="fm-slot vazio n${linha.length}" style="left:${x}%;top:${y}%"><div class="fm-vazio">+</div><div class="fm-nm">${pos}</div></div>`;
      usados.add(p.numero);
      const ov=Motor.overallEm(p,pos,this.roleDe(i,p.numero));
      const fPos=Evolucao.fatorPosicaoTreino(p,pos);
      const adq=fPos>=1?'nat':fPos>=0.7?'trein':'impro';
      const nf=notaForma(p), e=Math.round(p.energia);
      return `<div class="fm-slot n${linha.length} ${adq} ${sel===p.numero?'sel':''}" data-pnum="${p.numero}" draggable="true" style="left:${x}%;top:${y}%"
          title="${esc(p.nome)} · ${pos} · força ${ov}${nf!=null?' · nota '+nf.toFixed(1):''} · energia ${e}%">
        <div class="fm-shirt-wrap">${this.camisaSVG(t.cor1||'#333',t.cor2||'#fff',p.numero)}<span class="fm-ovr">${ov}</span></div>
        <div class="fm-nm">${esc(p.nome.split(' ').slice(-1)[0])}</div>
        <div class="fm-info"><span style="color:${this.corNota(nf)}">${nf!=null?nf.toFixed(1):'–'}</span><span class="fm-ener mini"><span style="width:${e}%;background:${corEnergia(e)}"></span></span></div>
      </div>`;
    }).join('')).join('');
    const setorBanco=this.bancoSetor||'';
    const bancoLista=[...banco].filter(p=>!setorBanco||p.setorNat===setorBanco)
      .sort((a,b)=> this.bancoOrdem==='energia' ? b.energia-a.energia : b.forca-a.forca);
    const placas=(k)=>[0,1,2].map(j=>`<span class="fm-placa p${(k+j)%3}">${this.PLACAS[(k+j)%this.PLACAS.length]}</span>`).join('');
    const selP=sel!=null?t.players.find(p=>p.numero===sel):null;
    const selPos=selP?this.posDe(i,selP.numero):null;
    const selTit=selP && selPos!=='BANCO' && selPos!=='FORA';

    const E=this.estadual, bannerEst=(E && this.rodada===0 && ['pendente','andamento'].includes(E.status)) ? `
    <div class="est-banner"><span class="est-ico">🏆</span><div class="est-txt"><b>${esc(E.nome)}</b><small>Pré-temporada · ${E.status==='pendente'?`até ${this.fmtReais(this.premioMaxEstadual())} em prêmios`:`${Estadual.FASES[E.fase]} · ${this.fmtReais(E.ganhos)} ganhos`}</small></div>
      <button class="btn sm" id="estPular">Pular</button><button class="btn primary" id="estAbrir">${E.status==='pendente'?'Disputar':'Continuar'}</button></div>` : '';
    el.innerHTML=`${bannerEst}
    <div class="fm-grid">
      <div class="fm-col fm-left">
        <div class="fm-card fm-elenco">
          <div class="fm-card-h"><span>Elenco</span>
            <span class="fm-card-sub">${t.players.length} jogadores · ${onze.length} titulares · ${banco.length} reservas</span></div>
          <div class="fm-filtros">
            <select class="mk-sel" id="filSetor" aria-label="Filtrar setor">
              <option value="">Todos setores</option>
              ${[['GK','Goleiros'],['DEF','Defesa'],['MEI','Meio'],['ATQ','Ataque']].map(([v,l])=>`<option value="${v}" ${fil.setor===v?'selected':''}>${l}</option>`).join('')}
            </select>
            <span class="fm-legenda">nota = média das 5 últimas</span>
          </div>
          <div class="fm-tablewrap"><table class="fm-table">
            <thead><tr>
              <th></th><th class="sortable" data-sort="setor">Pos${seta('setor')}</th>
              <th class="l sortable" data-sort="nome">Nome${seta('nome')}</th>
              <th class="sortable fm-col-id" data-sort="idade">Id${seta('idade')}</th>
              <th class="sortable" data-sort="ov">Frç${seta('ov')}</th>
              <th class="sortable" data-sort="nota">Nota${seta('nota')}</th>
              <th class="sortable" data-sort="energia">Energia${seta('energia')}</th>
              <th class="sortable fm-col-valor" data-sort="valor">Valor${seta('valor')}</th>
              <th class="fm-col-posdd">Posição</th>
            </tr></thead>
            <tbody>${linhasElenco}</tbody></table></div>
        </div>
        <div class="fm-duo">
          <div class="fm-card fm-moral">
            <div class="fm-card-h"><span>Moral do plantel</span></div>
            <div class="fm-big">${moralMed}<small>/100</small></div>
            <div class="fm-card-sub">${moralTxt}${insat?` · ${insat} insatisfeito${insat>1?'s':''}`:''}</div>
          </div>
          <div class="fm-card fm-cargo">
            <div class="fm-card-h"><span>Segurança no cargo</span><button class="fm-info-btn" id="btnConfInfo" title="O que mexe na confiança">ⓘ Entenda</button></div>
            ${this.ultimato?`<div class="fm-ultimato">⏳ Prazo da diretoria: até a rodada <b>${this.ultimato.rodadaLimite}</b>, acima de <b>${this.ultimato.limiar}</b></div>`:''}
            <div class="fm-big" style="color:${humor.cor}">${conf}<small>/100</small></div>
            <div class="pres-bar"><div class="pres-bar-fill" style="width:${Math.max(0,Math.min(100,conf))}%;background:${humor.cor}"></div>
              <div class="pres-bar-corte" style="left:${Math.max(0,Math.min(100,corte))}%" title="Demissão se cair até ${corte}"></div></div>
            <div class="fm-card-sub">${humor.txt} · demissão se cair até <b>${corte}</b></div>
            <div class="fm-pres">🤵 “${esc(this.falaPresidenteAtual())}”</div>
            <div class="fm-cargo-acoes"><button class="fm-info-btn" id="btnPedirDemissao">🚪 Pedir demissão</button></div>
          </div>
        </div>
      </div>

      <div class="fm-col fm-right">
        <div class="fm-row2">
          <div class="fm-card fm-form-card">
            <div class="fm-card-h"><span>Formações</span><span class="fm-card-sub">DEF · MEI · ATA</span></div>
            <div class="fm-formgrid">${formBtns}</div>
            <div class="fm-formacoes-acoes">
              <button class="btn sm primary" id="btnEscalarAuto" title="Monta o melhor time nesta formação">⚡ Auto</button>
              <button class="btn sm" id="btn11Melhores" title="Testa todas as formações e escolhe a mais forte">★ 11 melhores</button>
              <button class="btn sm" id="btnDescansados" title="Prioriza quem está com mais energia">🔋 Descansados</button>
            </div>
            <div class="fm-tatica">
              <div><div class="fm-mini-h">Estilo</div><div class="opt-row">${['defensivo','normal','ofensivo'].map(s=>
                `<button class="opt ${c.estilo===s?'active':''}" data-est="${s}">${s}</button>`).join('')}</div></div>
              <div><div class="fm-mini-h">Marcação</div><div class="opt-row">${[['leve','leve'],['pesada','pesada'],['muito_pesada','muito']].map(([v,l])=>
                `<button class="opt ${c.marcacao===v?'active':''}" data-mrc="${v}">${l}</button>`).join('')}</div></div>
            </div>
          </div>
          <div class="fm-card fm-adv">
            ${advHTML}
            ${acao}
            ${!live&&!fimRod&&!acabou?`<button class="btn sm fm-descansar" id="btnDescansarEsc" title="Avança um dia: +2% de energia pra todo o elenco">＋1 dia de descanso</button>`:''}
            ${!live&&!fimRod&&!acabou&&this.podeBonusEnergia()?`<button class="btn sm fm-descansar fm-bonus" id="btnBonusEnergia" title="Bônus opcional: +${this.BONUS_ENERGIA} de energia pra todo o elenco, 1x por rodada">⚡ Fisioterapia extra (+${this.BONUS_ENERGIA})</button>`:''}
          </div>
        </div>

        <div class="fm-card fm-semana-card">
          <div class="fm-card-h"><span>Esta semana</span><span class="fm-card-sub">o dia destacado é hoje</span></div>
          <div class="fm-semana">${semana}</div>
        </div>

        <div class="fm-card fm-campo-card" id="fmCampoCard">
          <div class="fm-card-h"><span>Tática ${c.formacao} · força ${forcaMedia.toFixed(1)}</span>
            <span class="fm-card-sub">onze <b>${onze.length}/11</b> · T titular · R reserva
              <button class="fm-full-btn" id="btnCampoFull" title="Tela cheia" aria-label="Tela cheia">⤢</button></span></div>
          <div class="fm-dica ${sel!=null?'on':''}">${selP
            ? `<span><b>${esc(selP.nome)}</b> selecionado — toque em outro jogador (campo, banco ou elenco) para trocar.</span>
               ${selTit?`<label>Função <select id="selRole">${(ROLES_POS[selPos]||[]).map(r=>`<option ${this.roleDe(i,selP.numero)===r?'selected':''}>${r}</option>`).join('')}</select></label>`:''}
               <button class="btn sm" id="btnCancelaTroca">Cancelar</button>`
            : `<span>Toque num jogador e depois em outro para trocar${(typeof matchMedia==='function'&&matchMedia('(hover:hover)').matches)?' — ou arraste':''}.</span>`}</div>
          <div class="fm-estadio">
            <div class="fm-placas">${placas(0)}</div>
            <div class="fm-campo">
              <svg class="fm-linhas" viewBox="0 0 68 100" preserveAspectRatio="none" aria-hidden="true">
                <g fill="none" stroke="rgba(255,255,255,.28)" stroke-width=".45">
                  <rect x="2" y="2" width="64" height="96"/>
                  <line x1="2" y1="50" x2="66" y2="50"/>
                  <circle cx="34" cy="50" r="7.5"/><circle cx="34" cy="50" r=".6" fill="rgba(255,255,255,.4)"/>
                  <rect x="15" y="2" width="38" height="14"/><rect x="25" y="2" width="18" height="5"/>
                  <path d="M27 16 A7.5 7.5 0 0 0 41 16"/><circle cx="34" cy="11" r=".5" fill="rgba(255,255,255,.4)"/>
                  <rect x="15" y="84" width="38" height="14"/><rect x="25" y="93" width="18" height="5"/>
                  <path d="M27 84 A7.5 7.5 0 0 1 41 84"/><circle cx="34" cy="89" r=".5" fill="rgba(255,255,255,.4)"/>
                  <rect x="29" y=".4" width="10" height="1.6"/><rect x="29" y="98" width="10" height="1.6"/>
                </g>
              </svg>
              ${camisas}
            </div>
            <div class="fm-placas">${placas(3)}</div>
          </div>
          <div class="fm-legenda-adq"><span class="nat">natural</span><span class="trein">treinada</span><span class="impro">improvisada</span></div>
          <div class="fm-banco">
            <div class="fm-banco-h"><span>Banco (${banco.length}/12)</span>
              <span class="fm-banco-filtros">
                ${[['','Todos'],['GK','GOL'],['DEF','DEF'],['MEI','MEI'],['ATQ','ATA']].map(([v,l])=>`<button class="opt ${setorBanco===v?'active':''}" data-bset="${v}">${l}</button>`).join('')}
                <button class="opt" data-bord title="Ordenar">${this.bancoOrdem==='energia'?'🔋 energia':'💪 força'}</button>
              </span></div>
            <div class="fm-banco-lista">${bancoLista.map(p=>{ const e=Math.round(p.energia);
              return `<button class="fm-chip ${sel===p.numero?'sel':''}" data-pnum="${p.numero}" draggable="true">
                <span class="tr-badge r">R</span><b>${esc(p.nome.split(' ').slice(-1)[0])}</b><small>${p.setorNat||''} · ${p.forca} · ${e}%</small></button>`; }).join('')
              || '<span class="fm-card-sub">Nenhum reserva neste filtro.</span>'}</div>
          </div>
        </div>
      </div>
    </div>`;

    // ---------- handlers ----------
    const re=()=>this.renderEscala();
    const bJog=document.getElementById('btnJogarEsc'); if(bJog) bJog.onclick=()=>this.jogarRodada();
    el.querySelectorAll('[data-ir-arena]').forEach(b=>b.onclick=()=>this.showTab('arena'));
    const bDesc=document.getElementById('btnDescansarEsc'); if(bDesc) bDesc.onclick=()=>{ this.descansar(); this.showTab('escala'); };
    const bBon=document.getElementById('btnBonusEnergia'); if(bBon) bBon.onclick=()=>this.bonusEnergiaUI();
    el.querySelectorAll('[data-form]').forEach(b=>b.onclick=()=>{ this.aplicarFormacao(i,b.dataset.form); this._trocaSel=null; re(); });
    document.getElementById('btnEscalarAuto').onclick=()=>{ this.escalarMelhor(); this._trocaSel=null; this.renderShell(); this.showTab('escala'); };
    document.getElementById('btn11Melhores').onclick=()=>{ const f=this.escalar11Melhores(); this._trocaSel=null; this.renderShell(); this.showTab('escala');
      if(f) Tutorial.toast(`★ A formação mais forte do seu elenco é a <b>${f}</b>.`); };
    document.getElementById('btnDescansados').onclick=()=>{ this.escalarCom(i,{descansados:true}); this._trocaSel=null; this.renderShell(); this.showTab('escala'); };
    el.querySelectorAll('[data-est]').forEach(b=>b.onclick=()=>{ c.estilo=b.dataset.est; re(); });
    el.querySelectorAll('[data-mrc]').forEach(b=>b.onclick=()=>{ c.marcacao=b.dataset.mrc; re(); });
    el.querySelectorAll('.mk-posdd').forEach(dd=>dd.onchange=()=>{
      const err=this.moverJogador(i,+dd.dataset.pnum,dd.value);
      if(err){ dd.value=this.posDe(i,+dd.dataset.pnum); return this.avisoFLK('Não deu', err); }
      re();
    });
    el.querySelectorAll('.mk-nome-link').forEach(a=>a.onclick=(ev)=>{ ev.stopPropagation(); this.selPlayer=+a.dataset.modal; this.abrirFichaModal(i,+a.dataset.modal); });
    el.querySelectorAll('.fm-row').forEach(r=>r.onclick=(ev)=>{ if(ev.target.closest('select')||ev.target.closest('a')) return; this.tocarJogador(+r.dataset.pnum); });
    el.querySelectorAll('.fm-slot[data-pnum], .fm-chip[data-pnum]').forEach(s=>s.onclick=()=>this.tocarJogador(+s.dataset.pnum));
    // arrastar e soltar (desktop): solta um jogador sobre outro para trocar
    el.querySelectorAll('[draggable="true"][data-pnum]').forEach(d=>{
      d.addEventListener('dragstart',ev=>{ ev.dataTransfer.setData('text/plain',d.dataset.pnum); ev.dataTransfer.effectAllowed='move'; });
      d.addEventListener('dragover',ev=>{ ev.preventDefault(); d.classList.add('drop'); });
      d.addEventListener('dragleave',()=>d.classList.remove('drop'));
      d.addEventListener('drop',ev=>{ ev.preventDefault(); d.classList.remove('drop');
        const de=+ev.dataTransfer.getData('text/plain'), para=+d.dataset.pnum; if(!de||de===para) return;
        const err=this.trocarJogadores(i,de,para); this._trocaSel=null;
        if(err) this.avisoFLK('Troca não feita',err); re(); });
    });
    const bci=document.getElementById('btnConfInfo'); if(bci) bci.onclick=()=>this.abrirExplicacaoConfianca();
    const bpd=document.getElementById('btnPedirDemissao'); if(bpd) bpd.onclick=()=>this.pedirDemissaoUI();
    const bc=document.getElementById('btnCancelaTroca'); if(bc) bc.onclick=()=>{ this._trocaSel=null; re(); };
    const sr=document.getElementById('selRole'); if(sr) sr.onchange=()=>{ c.roleEscala[sel]=sr.value; re(); };
    el.querySelectorAll('[data-bset]').forEach(b=>b.onclick=()=>{ this.bancoSetor=b.dataset.bset; re(); });
    const bo=el.querySelector('[data-bord]'); if(bo) bo.onclick=()=>{ this.bancoOrdem=this.bancoOrdem==='energia'?'forca':'energia'; re(); };
    el.querySelectorAll('th.sortable').forEach(th=>th.onclick=()=>{
      const col=th.dataset.sort;
      if(srt.col===col) srt.dir*=-1; else this.elencoSort={col, dir:(col==='nome'||col==='setor')?1:-1};
      re(); });
    const eA=document.getElementById('estAbrir'); if(eA) eA.onclick=()=>this.abrirEstadualUI();
    const eP=document.getElementById('estPular'); if(eP) eP.onclick=()=>{ this.resolverEstadualRestante(); this.renderShell(); this.showTab('escala'); };
    const fs=document.getElementById('filSetor'); if(fs) fs.onchange=()=>{ this.elencoFiltro.setor=fs.value; re(); };
    const full=document.getElementById('btnCampoFull'), card=document.getElementById('fmCampoCard');
    if(this._campoFull) card.classList.add('fm-full');
    if(full) full.onclick=()=>{ this._campoFull=!this._campoFull; card.classList.toggle('fm-full',this._campoFull); };
  },

  // abre a ficha do jogador como MODAL sobre a tela
  abrirFichaModal(i, num){
    const sel=this.teams[i].players.find(p=>p.numero===num); if(!sel) return;
    let ov=document.getElementById('fichaModal');
    if(!ov){ ov=document.createElement('div'); ov.id='fichaModal'; document.querySelector('.wrap').appendChild(ov); }
    ov.innerHTML=`<div class="fmodal-bg"><div class="fmodal-box">
      <button class="fmodal-close" id="fmClose">✕</button>
      <div class="fmodal-layout">
        ${this.cardHTML(i,sel)}
        <div class="fmodal-ficha">${this.fichaHTML(i,sel)}
          ${this.olheiroHTML(sel)}
          ${i===this.myTeam?`<div class="ficha-acoes">
            <button class="btn sm" id="fmVender">${sel.aVenda?'✕ Tirar da venda':'💰 Vender'}</button>
            <button class="btn sm primary" id="fmLeilao" ${this.leilaoDe(sel.pid)||(this.leiloes||[]).some(l=>l.pid===sel.pid)||!this.podeRevender(sel)?'disabled':''}>🔨 Leilão</button>
            <span class="ficha-acoes-hint">${!this.podeRevender(sel)?`⏳ Recém-contratado: venda liberada na rodada ${this.rodadaLiberaRevenda(sel)}.`:this.leilaoDe(sel.pid)?'Leilão em andamento — veja no Mercado.':sel.aVenda?'À venda: clubes interessados mandam propostas ao fim das rodadas.':`Leilão começa em ${this.fmtReais(this.valorMercadoReais(sel)*this.LEILAO_INICIO)} (60% do valor).`}</span>
          </div>`:''}</div>
      </div>
    </div></div>`;
    document.getElementById('fmClose').onclick=()=>ov.remove();
    const bv=document.getElementById('fmVender'); if(bv) bv.onclick=()=>{
      if(!sel.aVenda && !this.podeRevender(sel)){ Tutorial.toast(`⏳ ${this.esc(sel.nome)} acabou de chegar: venda liberada na rodada ${this.rodadaLiberaRevenda(sel)}.`); return; }
      sel.aVenda=!sel.aVenda; this.salvarSupabase(true); this.renderMercado();
      Tutorial.toast(sel.aVenda?`💰 <b>${this.esc(sel.nome)}</b> está à venda. Propostas chegam ao fim das rodadas.`:`${this.esc(sel.nome)} saiu da lista de venda.`);
      this.abrirFichaModal(i,num); };
    const bl=document.getElementById('fmLeilao'); if(bl) bl.onclick=()=>{ ov.remove(); this.leilaoRapido(sel.pid); };
    const bo=document.getElementById('fmOlheiro'); if(bo) bo.onclick=()=>this.olheiroUI(i,num);
    ov.querySelector('.fmodal-bg').onclick=(e)=>{ if(e.target.classList.contains('fmodal-bg')) ov.remove(); };
    // efeito 3D + glare no card (adaptado do card enviado pelo usuário)
    const card=ov.querySelector('.pcard'), glare=ov.querySelector('.pcard-glare');
    if(card){
      card.addEventListener('mousemove', (e)=>{
        const r=card.getBoundingClientRect();
        const x=(e.clientX-r.left)/r.width, y=(e.clientY-r.top)/r.height;
        card.style.transform=`rotateX(${(0.5-y)*14}deg) rotateY(${(x-0.5)*14}deg) scale(1.02)`;
        glare.style.opacity='1';
        glare.style.background=`radial-gradient(circle at ${x*100}% ${y*100}%, rgba(255,255,255,.32), rgba(255,255,255,0) 55%)`;
      });
      card.addEventListener('mouseleave', ()=>{
        card.style.transform='rotateX(0) rotateY(0) scale(1)'; glare.style.opacity='0';
      });
    }
  },

  // CARD do jogador (foto + nome + 3 overalls por setor), estilo colecionável
  cardHTML(i, sel){
    const flags=(window.MOCK_DATA&&window.MOCK_DATA.flags)||{};
    const setores=Motor.melhorPorSetor(sel); // {DEF,MEI,ATQ}
    const fotoBg = sel.foto
      ? `<img class="pcard-photo" src="${sel.foto}" alt="${sel.nome}" onerror="this.style.display='none';this.nextElementSibling.style.display='block'">
         <div class="pcard-silhueta" style="display:none">${this.silhuetaSVG()}</div>`
      : `<div class="pcard-silhueta">${this.silhuetaSVG()}</div>`;
    return `<div class="pcard-stage"><div class="pcard">
      <div class="pcard-inner">
        ${fotoBg}
        <div class="pcard-fade"></div>
        <div class="pcard-bottom">
          <div class="pcard-name">${sel.nome}</div>
          <div class="pcard-stats">
            <div class="pcard-stat"><span class="pcs-v">${setores.DEF.ov}</span><span class="pcs-k">DEF</span></div>
            <div class="pcard-stat"><span class="pcs-v">${setores.MEI.ov}</span><span class="pcs-k">MEI</span></div>
            <div class="pcard-stat"><span class="pcs-v">${setores.ATQ.ov}</span><span class="pcs-k">ATQ</span></div>
          </div>
        </div>
        <div class="pcard-glare"></div>
      </div>
    </div></div>`;
  },

  // silhueta genérica (fallback quando não há foto)
  silhuetaSVG(){
    return `<svg viewBox="0 0 380 540" xmlns="http://www.w3.org/2000/svg" class="pcard-sil-svg">
      <defs><radialGradient id="silbg" cx="50%" cy="20%" r="85%">
        <stop offset="0%" stop-color="#1e2a1c"/><stop offset="60%" stop-color="#12160f"/><stop offset="100%" stop-color="#05070a"/>
      </radialGradient></defs>
      <rect width="380" height="540" fill="url(#silbg)"/>
      <g fill="#2a3320" opacity="0.9">
        <circle cx="190" cy="200" r="70"/>
        <path d="M90,540 Q90,360 190,340 Q290,360 290,540 Z"/>
      </g>
      <circle cx="190" cy="200" r="70" fill="none" stroke="#3a4a2a" stroke-width="2"/>
    </svg>`;
  },



  fichaHTML(i, sel, onzeNums){
    const flags=(window.MOCK_DATA&&window.MOCK_DATA.flags)||{};
    const melhor=Motor.melhorGeral(sel); // {ov, role, pos} — melhor posição+role
    return `
      <div class="ficha-grid">
        <div class="ficha-col">
          <div class="ficha-nome">${flags[sel.pais]||''} ${sel.nome}
            <span class="ficha-badge">${melhor.pos} · ${melhor.role}</span></div>
          <div class="ficha-line"><span>Setor natural</span><b>${sel.setorNat||'–'}</b></div>
          <div class="ficha-line"><span>Idade</span><b>${sel.idade||'–'} anos</b></div>
          <div class="ficha-line"><span>Pé</span><b>${sel.peDominante||'–'}${sel.peFraco?` (fraco ${sel.peFraco}★)`:''}</b></div>
          <div class="ficha-line"><span>Altura / Peso</span><b>${sel.altura?sel.altura.toFixed(2)+'m':'–'} / ${sel.peso?Math.round(sel.peso)+'kg':'–'}</b></div>
          <div class="ficha-line"><span>Contrato</span><b>${this.contratoTxt(sel.contratoMeses)}</b></div>
          <div class="ficha-line"><span>Temporada (J/G/A)</span><b>${sel.jogosTemp||0} / ${sel.golsTemp||0} / ${sel.assistTemp||0}</b></div>
          <div class="ficha-line"><span>Nota média</span>${this.notaChip(this.notaMediaTemp(sel))}${sel._notaRodada?` <span style="color:var(--muted);font-size:.85em">(últ. ${this.notaChip(sel._notaRodada)})</span>`:''}</div>
          ${(()=>{ const ehRes=onzeNums&&!onzeNums.includes(sel.numero); const st=Rating.statusJogador(sel,ehRes); const m=Rating.moralDe(sel);
            return `<div class="ficha-line"><span>Moral</span><b style="color:${st.cor}">${st.emoji} ${st.txt}</b> <span style="color:var(--muted);font-size:.85em">(${Math.round(m)})</span></div>`; })()}
          <div class="ficha-line"><span>Carreira (J/G/A)</span><b>${sel.jogos||0} / ${sel.gols||0} / ${sel.assist||0}</b></div>
          <div class="ficha-line"><span>Disciplina</span><b>🟨 ${sel.amarelos||0} · 🟥 ${sel.expulsoes||0}</b></div>
          ${this.indisponivel(sel)?`<div class="ficha-line"><span>Situação</span><b style="color:var(--loss)">${this.motivoIndisp(sel)}</b></div>`:''}
        </div>
        <div class="ficha-col">
          <div class="ficha-bigstat"><span>Overall · ${melhor.role}</span><b style="color:${Motor.corAdequacao(melhor.ov)}">${melhor.ov}</b></div>
          <div class="ficha-bigstat"><span>Energia</span><b style="color:${sel.energia<40?'var(--loss)':'var(--lemon)'}">${Math.round(sel.energia)}%</b></div>
          <div class="ficha-line"><span>Valor</span><b>${this.fmtM(sel.valor)} ${this.tendenciaHTML(sel)}</b></div>
          <div class="ficha-line"><span>Salário</span><b>${this.fmtm(sel.salario)}/mês</b></div>
          ${this.ascensaoHTML(sel)}
        </div>
      </div>`;
  },

  // A1: média de nota da temporada (null se ainda não jogou)
  notaMediaTemp(p){ return (p._qtdNotas>0) ? (p._somaNotas/p._qtdNotas) : null; },
  // A1: cor da nota estilo boletim (verde ≥7, amarelo ≥5, vermelho abaixo)
  corNota(n){ if(n==null) return 'var(--muted)'; if(n>=7) return 'var(--lemon)'; if(n>=5) return '#e8c547'; return 'var(--loss)'; },
  // A1: chip HTML de uma nota (uma casa decimal, colorido). Vazio se null.
  notaChip(n){ if(n==null) return '<span style="color:var(--muted)">–</span>'; return `<b style="color:${this.corNota(n)}">${n.toFixed(1)}</b>`; },
  // escapa texto pra render seguro em innerHTML. Nomes de jogador hoje são gerados
  // pelo jogo, mas nome de clube/usuário (Bloco C) virá do usuário — usar sempre.
  esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); },

  // texto do pé ideal pra role (pra alertar quando trocado)
  peIdealTxt(posFM, role){
    const rdef=ROLES_DEF[posFM]&&ROLES_DEF[posFM][role];
    if(!rdef||!rdef.pe) return '';
    const lado=posFM.endsWith('R')?'D':posFM.endsWith('L')?'E':null;
    if(!lado) return '';
    const ideal=rdef.pe==='interno'?(lado==='D'?'E':'D'):lado;
    return ideal==='E'?'canhoto':'destro';
  },




  renderElenco(){
    const el=document.getElementById('tab-elenco');
    if(!this.teams.length){ el.innerHTML=this.vazioHTML(); return; }
    el.innerHTML=`
      <div class="team-pick-bar">
        <span class="tp-label">Ver elenco de</span>
        <select class="tp-sel" id="teamPickSel">
          ${(()=>{ const porDiv={};
            this.teams.forEach((t,i)=>{ const d=t.divisao||'?'; (porDiv[d]||(porDiv[d]=[])).push({t,i}); });
            return ['A','B','C','D','?'].filter(d=>porDiv[d]).map(d=>
              `<optgroup label="Série ${d}">${porDiv[d]
                .sort((x,y)=>x.t.nome.localeCompare(y.t.nome))
                .map(({t,i})=>`<option value="${i}" ${i===this.squadView?'selected':''}>${t.nome}</option>`).join('')}</optgroup>`
            ).join(''); })()}
        </select>
        <button class="btn sm" id="tpMeu">Meu clube</button>
      </div>
      <div id="elencoKpis"></div>
      <div class="panel">
        <div class="ptitle" id="squadTitle"></div>
        <div id="roster" class="el-wrap"></div>
      </div>`;
    document.getElementById('teamPickSel').onchange=(e)=>{ this.squadView=+e.target.value; this.renderElenco(); };
    document.getElementById('tpMeu').onclick=()=>{ this.squadView=this.myTeam; this.renderElenco(); };
    const t=this.teams[this.squadView];
    const onzeNums=new Set(this.squadView===this.myTeam? this.onzeDe(this.myTeam).map(p=>p.numero):[]);
    document.getElementById('squadTitle').innerHTML=
      `${t.nome} <span class="lbl">${t.players.length} atletas • força ${Motor.forcaOnze(Motor.escalarAuto(t,'4-4-2'),null).toFixed(1)}</span>`;
    const ord=[...t.players].sort((a,b)=>Motor.rendimento(b)-Motor.rendimento(a));
    const meu=this.squadView===this.myTeam, n=t.players.length||1;
    const idadeM=t.players.reduce((a,p)=>a+(p.idade||0),0)/n;
    const venc=t.players.filter(p=>(p.contratoMeses??99)<=12).length, les=t.players.filter(p=>p.lesionado).length, sus=t.players.filter(p=>p.suspenso>0).length;
    document.getElementById('elencoKpis').innerHTML=this.kpiStripHTML([
      {rotulo:'Força (melhor 11)', valor:Motor.forcaOnze(Motor.escalarAuto(t,'4-3-3'),null).toFixed(1), cor:'var(--lemon)'},
      {rotulo:'Idade média', valor:idadeM.toFixed(1).replace('.',','), sub:`${t.players.filter(p=>p.idade<=23).length} com até 23`},
      {rotulo:'Folha / mês', valor:this.fmtReais(this.folhaDe(this.squadView))},
      {rotulo:'Desfalques', valor:les+sus, cor:les+sus?'var(--loss)':'', sub:`${les} lesionado${les===1?'':'s'} · ${sus} suspenso${sus===1?'':'s'}`},
      {rotulo:'Contrato no fim', valor:venc, cor:venc?'#e8c547':'', sub:'12 meses ou menos'}]);
    const setorCor={GK:'#e8c547',DEF:'#4aa3ff',MEI:'#2ecc71',ATQ:'#ff5470'};
    document.getElementById('roster').innerHTML=`<table class="el-tab"><thead><tr><th>#</th><th class="l">Jogador</th><th>Pos</th><th>Idade</th><th title="Média das últimas 5 notas">Forma</th><th>Gols</th><th>Contrato</th><th>Força</th><th class="l">Energia</th></tr></thead><tbody>${ord.map(p=>{
      const low=p.energia<30, esc=onzeNums.has(p.numero), mg=Motor.melhorGeral(p), f=Forma.media(p._notas5);
      const ct=p.contratoMeses??null, ctCor=ct!=null&&ct<=12?'#e8c547':'var(--gray)';
      return `<tr class="${esc?'escalado':''} ${p.lesionado?'lesionado':''}" data-ficha="${p.numero}">
        <td class="num">${p.numero??''}</td>
        <td class="l el-nome"><span class="el-setor" style="background:${setorCor[p.setorNat]||'var(--gray2)'}"></span>${this.esc(p.nome)}${esc?' <span class="el-tit">titular</span>':''}${p.lesionado?` <span class="el-flag">🩹 ${p.lesionado}d</span>`:''}${p.suspenso>0?' <span class="el-flag">🟥 susp.</span>':''}${p.aVenda?' <span class="el-venda">à venda</span>':''}</td>
        <td><span class="pos-tag pos-${mg.pos}">${mg.pos}</span></td>
        <td>${p.idade??'–'}</td>
        <td class="${f==null?'dim':f>=7?'bom':f<6?'ruim':''}">${f==null?'–':f.toFixed(1).replace('.',',')}</td>
        <td>${p.golsTemp||0}</td>
        <td style="color:${ctCor}">${ct==null?'–':ct>=12?Math.round(ct/12)+' a':ct+' m'}</td>
        <td class="forca-num">${p.forca}${Rating.setaTendencia(p)}</td>
        <td class="l"><span class="barwrap"><span class="n">${Math.round(p.energia)}%</span><span class="bar"><i class="bar-en ${low?'low':''}" style="width:${p.energia}%"></i></span></span></td>
      </tr>`;}).join('')}</tbody></table>`;
    document.querySelectorAll('#roster [data-ficha]').forEach(r=>r.onclick=()=>this.abrirFichaModal(this.squadView,+r.dataset.ficha));
  },

  // faixa de KPIs no padrão FLK (Mercado, Finanças, Elenco)
  kpiStripHTML(items){
    return `<div class="kpi-strip">${items.map(k=>`<div class="kpi-c"><small>${k.rotulo}</small><b${k.cor?` style="color:${k.cor}"`:''}>${k.valor}</b>${k.sub?`<span>${k.sub}</span>`:''}</div>`).join('')}</div>`;
  },
  // formata reais grandes: R$ 80,00 M / R$ 253,5 mil
  fmtReais(v){
    const abs=Math.abs(v); const sinal=v<0?'-':'';
    if(abs>=1e6) return `${sinal}R$ ${(abs/1e6).toFixed(2).replace('.',',')} M`;
    if(abs>=1e3) return `${sinal}R$ ${(abs/1e3).toFixed(1).replace('.',',')} mil`;
    return `${sinal}R$ ${Math.round(abs)}`;
  },

  renderFinancas(){
    const el=document.getElementById('tab-financas');
    if(!this.teams.length){ el.innerHTML=this.vazioHTML(); return; }
    const i=this.myTeam, t=this.teams[i];
    const saldo=t.saldo||0;
    const folha=this.folhaDe(i);
    const patroc=this.patrocinioMensal(i);
    const bilheteEstim=this.rendaBilheteria(i,null);
    const emp=this.emprestimo;
    const parcela=emp?emp.parcela:0;
    const liquidoMes=patroc-folha-parcela;   // saldo mensal recorrente (sem bilheteria variável)
    const mesesFolego=folha>0?(saldo/Math.max(1,folha)):Infinity;
    // ordena jogadores por salário (maiores primeiro)
    const porSalario=[...t.players].sort((a,b)=>(b.salario||0)-(a.salario||0));
    const extrato=this.extrato||[];
    const saldoCor = saldo<0?'var(--loss)':saldo<folha?'#e8c547':'var(--lemon)';

    el.innerHTML=`
      <div class="fin-hero">
        <div class="fin-hero-saldo"><small>Saldo em caixa</small><b style="color:${saldoCor}">${this.fmtReais(saldo)}</b>
          <span>${isFinite(mesesFolego)?`Paga <b>${mesesFolego.toFixed(1).replace('.',',')}</b> ${mesesFolego>=1&&mesesFolego<2?'mês':'meses'} de folha sem nenhuma receita`:'Sem folha a pagar'}</span>
          <div class="fin-balanca" title="Por mês: entradas × saídas">
            ${(()=>{ const ent=patroc+bilheteEstim*2, sai=folha+parcela, tot=Math.max(1,ent+sai);
              return `<div class="fb-bar"><i class="ent" style="width:${ent/tot*100}%"></i><i class="sai" style="width:${sai/tot*100}%"></i></div>
                <div class="fb-leg"><span>▲ entra ~${this.fmtReais(ent)}/mês</span><span>▼ sai ${this.fmtReais(sai)}/mês</span></div>`; })()}
          </div></div>
        <div class="fin-hero-cont">${this.contadorHTML(this.projecaoCaixa(0,0))}</div>
      </div>

      <div class="fin-cards">
        <div class="fin-card">
          <div class="fin-card-h">🤝 Patrocínio / mês</div>
          <div class="fin-card-v" style="color:var(--lemon)">${this.fmtReais(patroc)}</div>
          <div class="fin-card-sub">contrato da Série ${t.divisao}${i===this.myTeam?' · varia com a confiança':''}</div>
        </div>
        <div class="fin-card">
          <div class="fin-card-h">🎟️ Bilheteria / jogo em casa</div>
          <div class="fin-card-v" style="color:var(--lemon)">~${this.fmtReais(bilheteEstim)}</div>
          <div class="fin-card-sub">estádio p/ ${this.CAP_ESTADIO[t.divisao]||8000} · lota conforme a fase</div>
        </div>
        <div class="fin-card">
          <div class="fin-card-h">💸 Folha salarial / mês</div>
          <div class="fin-card-v" style="color:var(--loss)">${this.fmtReais(folha)}</div>
          <div class="fin-card-sub">${t.players.length} jogadores · a cada 4 rodadas</div>
        </div>
        <div class="fin-card">
          <div class="fin-card-h">📊 Resultado mensal</div>
          <div class="fin-card-v" style="color:${liquidoMes<0?'var(--loss)':'var(--lemon)'}">${this.fmtReais(liquidoMes)}</div>
          <div class="fin-card-sub">patrocínio − folha${parcela?' − parcela':''} (fora bilheteria)</div>
        </div>
      </div>

      <div class="fin-emp">
        <div class="fin-emp-info">
          <div class="fin-emp-h">🏦 Empréstimo bancário</div>
          ${emp&&emp.saldoDevedor>0
            ? `<div class="fin-emp-sub">Devendo <b style="color:var(--loss)">${this.fmtReais(emp.saldoDevedor)}</b> · ${emp.parcelasRestantes}x de ${this.fmtReais(emp.parcela)}/mês</div>`
            : `<div class="fin-emp-sub">Crédito disponível: <b style="color:var(--lemon)">${this.fmtReais(this.emprestimoDisponivel())}</b> · ${this.PARCELAS_EMPRESTIMO}x com ${Math.round(this.JUROS_EMPRESTIMO*100)}% de juros</div>`}
        </div>
        <button class="btn sm primary" id="btnEmprestimo" ${this.emprestimoDisponivel()<=0?'disabled':''}>Pedir empréstimo</button>
      </div>

      <div class="grid-2" style="margin-top:16px">
        <div class="panel">
          <div class="ptitle">Maiores salários <span class="lbl">folha</span></div>
          <div class="mk-tablewrap" style="height:300px">
            <table class="mk-table"><colgroup><col style="width:auto"><col style="width:60px"><col style="width:110px"></colgroup>
              <thead><tr><th class="l">Jogador</th><th>OVR</th><th>Salário/mês</th></tr></thead>
              <tbody>${porSalario.map(p=>{
                const ov=Motor.melhorGeral(p).ov;
                return `<tr class="mk-row"><td class="l mk-nome">${p.nome}</td>
                  <td class="mk-f">${ov}${Rating.setaTendencia(p)}</td>
                  <td class="mk-money">${this.fmtReais((p.salario||0)*1000)}</td></tr>`;
              }).join('')}</tbody>
            </table>
          </div>
        </div>
        <div class="panel">
          <div class="ptitle">Extrato <span class="lbl">últimos lançamentos</span></div>
          <div id="finExtrato" class="mk-tablewrap" style="height:300px">
            ${extrato.length? extrato.map(e=>`
              <div class="fin-ext-row">
                <span class="fin-ext-desc">${e.desc}</span>
                <span class="fin-ext-rod">R${e.rodada}</span>
                <span class="fin-ext-val" style="color:${e.valor<0?'var(--loss)':'var(--lemon)'}">${this.fmtReais(e.valor)}</span>
              </div>`).join('')
              : '<div class="empty">Sem lançamentos ainda.</div>'}
          </div>
        </div>
      </div>`;
    const be=document.getElementById('btnEmprestimo');
    if(be) be.onclick=()=>this.abrirEmprestimoUI();
  },

  renderMercado(){
    const el=document.getElementById('tab-mercado');
    if(!el) return;
    if(!this.teams.length){ el.innerHTML=this.vazioHTML(); return; }
    const i=this.myTeam, t=this.teams[i];
    const saldo=t.saldo||0;
    const ofertas=(this.ofertasRecebidas||[]);
    // outros times: filtros (caixa / setor / divisão / idade) + ordenação
    const F=this.mercadoFiltro||(this.mercadoFiltro={caixa:'cabe', setor:'', div:'', idade:'', ord:'forca'});
    const alvos=[];
    this.teams.forEach((tm,ti)=>{ if(ti===i) return;
      tm.players.forEach(p=>{
        if(F.setor && p.setorNat!==F.setor) return;
        if(F.div && tm.divisao!==F.div) return;
        if(F.idade==='jovem' && !(p.idade<=23)) return;
        if(F.idade==='auge' && !(p.idade>=24 && p.idade<=29)) return;
        if(F.idade==='veterano' && !(p.idade>=30)) return;
        const preco=this.precoPedido(p);
        if(F.caixa==='cabe' && preco>saldo) return;
        if(F.caixa==='metade' && preco>saldo/2) return;
        alvos.push({p, ti, tm, preco, ov:Motor.melhorGeral(p).ov});
      });
    });
    const ORD={forca:(a,b)=>b.ov-a.ov||a.preco-b.preco, barato:(a,b)=>a.preco-b.preco||b.ov-a.ov,
      custo:(a,b)=>(b.ov/Math.max(1,b.preco/1e6))-(a.ov/Math.max(1,a.preco/1e6)), jovem:(a,b)=>a.p.idade-b.p.idade||b.ov-a.ov};
    alvos.sort((a,b)=>(b.p.aVenda-a.p.aVenda)||(ORD[F.ord]||ORD.forca)(a,b));
    const topAlvos=alvos.slice(0,60);
    const opt=(k,v,l)=>`<option value="${v}" ${F[k]===v?'selected':''}>${l}</option>`;

    el.innerHTML=`
      ${this.kpiStripHTML([
        {rotulo:'Caixa', valor:this.fmtReais(saldo), cor:saldo<0?'var(--loss)':'var(--lemon)'},
        {rotulo:'Folha / mês', valor:this.fmtReais(this.folhaDe(i)), sub:`${t.players.length} jogadores`},
        {rotulo:'À venda', valor:t.players.filter(p=>p.aVenda).length, sub:'marcados no seu elenco'},
        {rotulo:'Propostas', valor:ofertas.length, cor:ofertas.length?'#e8c547':'', sub:'esperando resposta'},
        {rotulo:'Leilões', valor:(this.leiloes||[]).length, cor:(this.leiloes||[]).length?'var(--lemon)':'', sub:'em andamento'}])}

      ${(this.leiloes||[]).length?`
      <div class="panel" style="margin-bottom:16px;border-color:var(--lemon)">
        <div class="ptitle">🔨 Leilões <span class="lbl">${this.leiloes.length}</span></div>
        ${this.leiloes.map(l=>{ const top=this.maiorLance(l), n=l.lances.filter(x=>!x.fora).length; return `
          <div class="fin-ext-row" style="align-items:center">
            <span class="fin-ext-desc"><b>${this.esc(l.nome)}</b> — ${n} clube${n===1?'':'s'} · maior lance <b style="color:var(--lemon)">${this.fmtReais(top.valor)}</b> (${this.esc(top.nome)}) · ${l.status==='decidir'?'<b style="color:#e8c547">encerrado: decida</b>':`${l.rodadas} rodada${l.rodadas===1?'':'s'}`}</span>
            <span style="display:flex;gap:6px"><button class="mini-btn" data-leilao="${l.pid}">Ver lances</button></span>
          </div>`; }).join('')}
      </div>`:''}
      ${ofertas.length?`
      <div class="panel" style="margin-bottom:16px;border-color:var(--lemon)">
        <div class="ptitle">📩 Propostas recebidas <span class="lbl">${ofertas.length}</span></div>
        ${ofertas.map(o=>`
          <div class="fin-ext-row" style="align-items:center">
            <span class="fin-ext-desc"><b>${o.nome}</b> — ${o.deNome} oferece <b style="color:var(--lemon)">${this.fmtReais(o.valor)}</b></span>
            <span style="display:flex;gap:6px">
              <button class="mini-btn" data-oferta-sim="${o.pid}">Aceitar</button>
              <button class="mini-btn ghost" data-oferta-nao="${o.pid}">Recusar</button>
            </span>
          </div>`).join('')}
      </div>`:''}

      <div class="grid-2">
        <div class="panel">
          <div class="ptitle">Meu elenco <span class="lbl">marque p/ vender</span></div>
          <div class="mk-tablewrap" style="height:360px">
            <table class="mk-table"><colgroup><col style="width:auto"><col style="width:62px"><col style="width:44px"><col style="width:90px"><col style="width:56px"></colgroup>
              <thead><tr><th class="l">Jogador</th><th>Pos</th><th>OVR</th><th>Valor</th><th>Venda</th></tr></thead>
              <tbody>${[...t.players].sort((a,b)=>Motor.melhorGeral(b).ov-Motor.melhorGeral(a).ov).map(p=>{
                const mg=Motor.melhorGeral(p); const ov=mg.ov;
                return `<tr class="mk-row"><td class="l mk-nome"><a class="mk-nome-link" data-mkmodal="${p.numero}" data-mkteam="${i}">${p.nome}</a> <span class="mk-idade">${p.idade}a</span></td>
                  <td><span class="mk-pos-tag setor-${p.setorNat}">${p.setorNat}</span> <span class="mk-pos-fm">${mg.pos}</span></td>
                  <td class="mk-f">${ov}${Rating.setaTendencia(p)}</td>
                  <td class="mk-money">${this.fmtM(p.valor)}</td>
                  <td><input type="checkbox" data-venda="${p.pid}" ${p.aVenda?'checked':''}></td></tr>`;
              }).join('')}</tbody>
            </table>
          </div>
        </div>
        <div class="panel">
          <div class="ptitle">Mercado <span class="lbl">outros clubes</span></div>
          <div class="mk-filtros-mercado">
            <select class="mk-sel" data-mf="caixa" aria-label="Caixa">${opt('caixa','cabe','💰 Cabe no caixa')}${opt('caixa','metade','💰 Até metade do caixa')}${opt('caixa','','💰 Qualquer preço')}</select>
            <select class="mk-sel" data-mf="setor" aria-label="Setor">${opt('setor','','Todos setores')}${opt('setor','GK','Goleiros')}${opt('setor','DEF','Defesa')}${opt('setor','MEI','Meio')}${opt('setor','ATQ','Ataque')}</select>
            <select class="mk-sel" data-mf="div" aria-label="Divisão">${opt('div','','Todas as séries')}${['A','B','C','D'].map(d=>opt('div',d,'Série '+d)).join('')}</select>
            <select class="mk-sel" data-mf="idade" aria-label="Idade">${opt('idade','','Qualquer idade')}${opt('idade','jovem','Até 23')}${opt('idade','auge','24 a 29')}${opt('idade','veterano','30+')}</select>
            <select class="mk-sel" data-mf="ord" aria-label="Ordenar">${opt('ord','forca','Ordenar: força')}${opt('ord','barato','Ordenar: mais barato')}${opt('ord','custo','Ordenar: custo-benefício')}${opt('ord','jovem','Ordenar: mais jovem')}</select>
            <span class="mk-count">${alvos.length>topAlvos.length?`${topAlvos.length} de ${alvos.length}`:alvos.length} jogador${alvos.length===1?'':'es'}</span>
          </div>
          <div class="mk-tablewrap" style="height:360px">
            <table class="mk-table"><colgroup><col style="width:auto"><col style="width:62px"><col style="width:44px"><col style="width:96px"><col style="width:80px"></colgroup>
              <thead><tr><th class="l">Jogador</th><th>Pos</th><th>OVR</th><th>Pedem</th><th></th></tr></thead>
              <tbody>${topAlvos.length?'':`<tr><td colspan="5" class="mk-vazio">Nenhum jogador com esses filtros${F.caixa?' dentro do seu caixa':''}. Tente outra série, setor ou "Qualquer preço".</td></tr>`}${topAlvos.map(({p,ti,tm,preco})=>{
                const mg=Motor.melhorGeral(p); const ov=mg.ov; const it=this.interesseJogador(p,ti);
                return `<tr class="mk-row${it.ok?'':' mk-recusa'}"><td class="l mk-nome">${p.aVenda?'🔖 ':''}<a class="mk-nome-link" data-mkmodal="${p.numero}" data-mkteam="${ti}">${p.nome}</a> <span class="mk-idade">${tm.abrev} · S${tm.divisao} · ${p.idade}a</span></td>
                  <td><span class="mk-pos-tag setor-${p.setorNat}">${p.setorNat}</span> <span class="mk-pos-fm">${mg.pos}</span></td>
                  <td class="mk-f">${ov}${Rating.setaTendencia(p)}</td>
                  <td class="mk-money" style="color:${preco>saldo?'var(--loss)':preco>saldo/2?'#e8c547':'var(--lemon)'}" title="Preço pedido pelo clube">${this.fmtReais(preco)}</td>
                  <td>${it.ok?`<button class="mini-btn" data-negociar="${p.pid}"${it.mult>1?` title="Pede salário ${Math.round((it.mult-1)*100)}% maior pra descer de série"`:''}>Negociar${it.mult>1?' ⚠️':''}</button>`:`<button class="mini-btn" data-negociar="${p.pid}" title="Não quer jogar na sua série">🚫 Recusa</button>`}</td></tr>`;
              }).join('')}</tbody>
            </table>
          </div>
        </div>
      </div>`;

    // handlers: toggle à venda
    el.querySelectorAll('[data-venda]').forEach(cb=>cb.onchange=()=>{
      const pid=+cb.dataset.venda; const p=t.players.find(x=>x.pid===pid);
      if(p && cb.checked && !this.podeRevender(p)){ cb.checked=false; this.avisoFLK('⏳ Recém-contratado', `${this.esc(p.nome)} acabou de chegar: dá pra vender a partir da rodada ${this.rodadaLiberaRevenda(p)}.`, '#e8c547'); return; }
      if(p) p.aVenda=cb.checked;
    });
    // handlers: clique no nome abre a ficha do jogador (meu elenco e mercado)
    el.querySelectorAll('.mk-nome-link').forEach(a=>a.onclick=(ev)=>{
      ev.stopPropagation();
      this.abrirFichaModal(+a.dataset.mkteam, +a.dataset.mkmodal);
    });
    // handlers: aceitar/recusar oferta
    el.querySelectorAll('[data-oferta-sim]').forEach(b=>b.onclick=()=>this.aceitarOfertaUI(+b.dataset.ofertaSim,true));
    el.querySelectorAll('[data-oferta-nao]').forEach(b=>b.onclick=()=>this.aceitarOfertaUI(+b.dataset.ofertaNao,false));
    // handlers: negociar compra
    el.querySelectorAll('[data-negociar]').forEach(b=>b.onclick=()=>this.negociarCompraUI(+b.dataset.negociar));
    el.querySelectorAll('[data-leilao]').forEach(b=>b.onclick=()=>this.verLeilaoUI(+b.dataset.leilao));
    // handlers: filtros do mercado
    el.querySelectorAll('[data-mf]').forEach(sel=>sel.onchange=()=>{ this.mercadoFiltro[sel.dataset.mf]=sel.value; this.renderMercado(); });
  },

  /* ====================================================================
     NEGOCIAÇÃO EM 3 ETAPAS (§6.1 item 6) — 1) taxa com o clube (piso visível)
     2) salário com o jogador (o mínimo que ele diz NÃO é o real) 3) fechar,
     com prazo do contrato e risco de aposentadoria. Em todas: o CONTADOR
     projeta caixa depois, variação por rodada e fim da temporada.
     ==================================================================== */
  // receita e despesa média por rodada (patrocínio e folha são mensais = 4 rodadas;
  // bilheteria em ~metade dos jogos). Base da projeção do contador.
  fluxoPorRodada(deltaFolhaMensal){
    const i=this.myTeam;
    const receita=this.patrocinioMensal(i)/4 + this.rendaBilheteria(i,null)/2;
    const parcela=(this.emprestimo&&this.emprestimo.parcela)?this.emprestimo.parcela/4:0;
    const folha=(this.folhaDe(i)+(deltaFolhaMensal||0))/4;
    return Math.round(receita-folha-parcela);
  },
  projecaoCaixa(deltaCaixa, deltaFolhaMensal){
    const caixa=(this.teams[this.myTeam].saldo||0)+(deltaCaixa||0);
    const porRodada=this.fluxoPorRodada(deltaFolhaMensal);
    const restantes=Math.max(0,(this.fixtures||[]).length-this.rodada);
    return {caixaDepois:caixa, porRodada, fim:caixa+porRodada*restantes, restantes,
      folhaDepois:this.folhaDe(this.myTeam)+(deltaFolhaMensal||0)};
  },
  contadorHTML(pr){
    const R=v=>this.fmtReais(v), cor=v=>v<0?'var(--loss)':'var(--lemon)';
    const fala = pr.caixaDepois<0 ? `Não cabe: o caixa fica em ${R(pr.caixaDepois)} na hora.`
      : pr.fim<0 ? `Cabe hoje, não cabe amanhã: com essa folha o ano termina em ${R(pr.fim)}.`
      : pr.porRodada<0 ? `Dá pra fazer, mas a folha come ${R(-pr.porRodada)} por rodada. Fecha o ano em ${R(pr.fim)}.`
      : `Cabe com folga. O ano fecha em ${R(pr.fim)}.`;
    return `<div class="contador ${pr.caixaDepois<0||pr.fim<0?'alerta':''}">
      <div class="contador-top"><span class="col-mic">🧮</span><div><div class="contador-nome">Seu contador</div>
        <div class="contador-fala">“${fala}”</div></div></div>
      <div class="mf-kpis"><div class="mf-kpi"><small>Caixa depois</small><b style="color:${cor(pr.caixaDepois)}" data-ct="caixa">${R(pr.caixaDepois)}</b></div>
        <div class="mf-kpi"><small>Por rodada</small><b style="color:${cor(pr.porRodada)}" data-ct="rodada">${pr.porRodada>=0?'+':''}${R(pr.porRodada)}</b></div>
        <div class="mf-kpi"><small>Fim da temporada</small><b style="color:${cor(pr.fim)}" data-ct="fim">${R(pr.fim)}</b></div></div>
      <div class="contador-folha">Folha depois: <b>${R(pr.folhaDepois)}/mês</b> · ${pr.restantes} rodada${pr.restantes===1?'':'s'} até o fim</div>
    </div>`;
  },
  // risco de parar por idade no fim da temporada (usado na compra e na aposentadoria)
  chanceAposentadoria(p){
    const id=p.idade||0;
    if(id<=32) return 0;
    return ({33:0.10,34:0.25,35:0.45,36:0.65})[id] ?? 0.85;
  },
  // salário que o jogador pede pra vir (em MIL/mês): o atual + 10% pra trocar de clube.
  // O "real" (escondido) pode ser até 12% maior — o empresário testa o mercado.
  pedidoSalarial(p){ const it=this.interesseJogador(p); return Math.max(3, Math.round(Math.max(p.salario||0, this.salarioMercado(p))*1.10*(it.ok?it.mult:1))); },
  cabecaNegociacao(p, ti, rotuloDir, valorDir){
    const mg=Motor.melhorGeral(p);
    return `<div class="neg-top">${this.escudoHTML(this.teams[ti],40)}<div class="neg-id"><div class="mf-nome">${this.esc(p.nome)}</div>
      <div class="mf-sub">${this.esc(this.teams[ti].nome)} · ${mg.pos} · ${p.idade||'–'} anos · força ${mg.ov}</div></div>
      <div class="neg-dir"><small>${rotuloDir}</small><b>${valorDir}</b></div></div>`;
  },

  negociarCompraUI(pid){
    const ti=this.timeDoJogador(pid); if(ti<0||ti===this.myTeam) return;
    const p=this.teams[ti].players.find(x=>x.pid===pid);
    const it=this.interesseJogador(p, ti);
    if(!it.ok){ this.avisoFLK('🚫 Ele não quer vir', `${this.esc(p.nome)}: ${it.motivo}`, 'var(--loss)'); return; }
    const alvo=this.precoPedido(p), piso=alvo*0.6;
    const neg={pid, ti, taxa:null, salReal:Math.round(this.pedidoSalarial(p)*(1+Math.random()*0.12)), salPedido:this.pedidoSalarial(p)};
    this._negAtual=neg;
    this.negEtapa1(neg, Math.ceil(alvo/1e5)/10);
  },
  negEtapa1(neg, sugestaoM, contra){
    const p=this.teams[neg.ti].players.find(x=>x.pid===neg.pid); if(!p) return;
    const alvo=this.precoPedido(p), piso=alvo*0.6, clube=this.teams[neg.ti].nome;
    const sug=contra?contra/1e6:sugestaoM;
    const pr=this.projecaoCaixa(-sug*1e6, this.pedidoSalarial(p)*1000);
    this.modalFLK({titulo:`<span class="neg-etapa">Etapa 1 de 3 · taxa com o clube</span>Proposta por ${this.esc(p.nome)}`,
      corpoHTML:`<div class="mf">${this.cabecaNegociacao(p, neg.ti, 'Pedido', this.fmtReais(alvo))}
        ${contra?`<div class="mf-destaque"><small>Contraproposta do ${this.esc(clube)}</small><b>${this.fmtReais(contra)}</b><span>Ofereça esse valor (ou mais) e a taxa fecha.</span></div>`:''}
        <div class="mf-aviso">Abaixo de <b>${this.fmtReais(piso)}</b> o ${this.esc(clube)} recusa direto.${(()=>{ const it=this.interesseJogador(p,neg.ti); return it.mult>1?`<br>⚠️ ${this.esc(it.motivo)} (+${Math.round((it.mult-1)*100)}% no salário)`:''; })()}</div>
        <div data-contador>${this.contadorHTML(pr)}</div>
        <div class="mf-sub">Primeiro acerta-se a TAXA com o clube. O salário vem na etapa seguinte (estimativa: ${this.fmtReais(this.pedidoSalarial(p)*1000)}/mês).</div></div>`,
      campos:[{id:'oferta', label:'Valor da proposta (em milhões)', tipo:'number', valor:sug.toFixed(1)}],
      botoes:[{txt:'Cancelar', tipo:'sm'},
        {txt:'Enviar proposta', tipo:'primary', onClick:(v)=>{
          const oferta=Math.round(parseFloat(String(v.oferta).replace(',','.'))*1e6);
          if(!(oferta>0)){ this.avisoFLK('Oferta inválida','Digite um valor em milhões (ex: 3,5).','var(--loss)',{onClose:()=>this.negEtapa1(neg,sug)}); return false; }
          if((this.teams[this.myTeam].saldo||0)<oferta){ this.avisoFLK('Saldo insuficiente','Você não tem caixa para essa oferta.','var(--loss)',{onClose:()=>this.negEtapa1(neg,sug)}); return false; }
          const r=this.avaliarOfertaCompra(neg.pid, oferta);
          if(r.decisao==='aceita'){ neg.taxa=oferta; this.negEtapa2(neg); return false; }
          if(r.decisao==='recusa'){ this.avisoFLK('❌ Proposta recusada', `O ${this.esc(clube)} nem considerou: “${r.fala}”`,'var(--loss)',{onClose:()=>this.negEtapa1(neg,sug)}); return false; }
          this.negEtapa1(neg, sug, r.contra); return false;
        }}],
      aoAbrir:(el)=>this.ligarContador(el,'oferta',v=>this.projecaoCaixa(-v*1e6, this.pedidoSalarial(p)*1000)),
    });
  },
  negEtapa2(neg, contraSal){
    const p=this.teams[neg.ti].players.find(x=>x.pid===neg.pid); if(!p) return;
    const sug=contraSal||neg.salPedido;
    this.modalFLK({titulo:`<span class="neg-etapa">Etapa 2 de 3 · salário com o jogador</span>Salário de ${this.esc(p.nome)}`,
      corpoHTML:`<div class="mf">${this.cabecaNegociacao(p, neg.ti, 'Taxa acertada', this.fmtReais(neg.taxa))}
        <div class="mf-destaque"><small>${contraSal?'O empresário contrapropõe':'Taxa aceita'}</small>
          <b>${contraSal?`Ele pede ${this.fmtReais(contraSal*1000)}/mês`:`O ${this.esc(this.teams[neg.ti].nome)} aceitou ${this.fmtReais(neg.taxa)}`}</b>
          <span>${contraSal?'Abaixo disso o empresário não fecha.':'Falta acertar o salário com o jogador.'}</span></div>
        <div class="mf-aviso">O jogador diz que o mínimo é <b>${this.fmtReais(neg.salPedido*1000)}/mês</b>.</div>
        <div data-contador>${this.contadorHTML(this.projecaoCaixa(-neg.taxa, sug*1000))}</div>
        <div class="mf-sub">A taxa já está fechada — daqui em diante você negocia só com o jogador.</div></div>`,
      campos:[{id:'sal', label:'Salário oferecido (em mil por mês)', tipo:'number', valor:String(sug)}],
      botoes:[{txt:'Cancelar', tipo:'sm'},
        {txt:'Enviar termos', tipo:'primary', onClick:(v)=>{
          const sal=Math.round(parseFloat(String(v.sal).replace(',','.')));
          if(!(sal>0)){ this.avisoFLK('Salário inválido','Digite o salário em mil por mês (ex: 40).','var(--loss)',{onClose:()=>this.negEtapa2(neg,contraSal)}); return false; }
          if(sal<neg.salPedido){ this.avisoFLK('❌ Abaixo do mínimo',`O jogador não aceita menos de ${this.fmtReais(neg.salPedido*1000)}/mês.`,'var(--loss)',{onClose:()=>this.negEtapa2(neg,contraSal)}); return false; }
          if(sal<neg.salReal){ this.negEtapa2(neg, neg.salReal); return false; }
          neg.sal=sal; this.negEtapa3(neg); return false;
        }}],
      aoAbrir:(el)=>this.ligarContador(el,'sal',v=>this.projecaoCaixa(-neg.taxa, v*1000)),
    });
  },
  negEtapa3(neg){
    const p=this.teams[neg.ti].players.find(x=>x.pid===neg.pid); if(!p) return;
    const risco=this.chanceAposentadoria(p);
    const pr=this.projecaoCaixa(-neg.taxa, neg.sal*1000);
    this.modalFLK({titulo:`<span class="neg-etapa">Etapa 3 de 3 · fechar</span>Contratar ${this.esc(p.nome)}`,
      corpoHTML:`<div class="mf">${this.cabecaNegociacao(p, neg.ti, 'Taxa', this.fmtReais(neg.taxa))}
        ${risco>0?`<div class="mf-destaque alerta"><small>Risco</small><b>${Math.round(risco*100)}% de chance de se aposentar</b><span>Aos ${p.idade} anos, ${this.esc(p.nome.split(' ')[0])} pode parar no fim desta temporada.</span></div>`:''}
        <div class="mf-lista"><div><b>Taxa ao ${this.esc(this.teams[neg.ti].nome)}</b><span>${this.fmtReais(neg.taxa)}</span></div>
          <div><b>Salário</b><span>${this.fmtReais(neg.sal*1000)}/mês</span></div></div>
        ${this.contadorHTML(pr)}
        <div class="mf-sub">Clube e jogador já concordaram. Escolha o prazo e confirme.</div></div>`,
      campos:[{id:'anos', label:'Prazo do contrato (anos: 1 a 4)', tipo:'number', valor:risco>=0.45?'1':'2'}],
      botoes:[{txt:'Cancelar', tipo:'sm'},
        {txt:'Aceitar e fechar', tipo:'primary', onClick:(v)=>{
          const anos=Math.max(1,Math.min(4,Math.round(+v.anos||2)));
          const res=this.executarTransferencia(neg.pid, this.myTeam, neg.taxa);
          if(res.ok){ const j=res.jogador; j.salario=neg.sal; j.contratoMeses=anos*12;
            this.salvarSupabase(true); this.renderShell(); this.showTab('mercado'); }
          this._negAtual=null;
          this.avisoFLK(res.ok?'✅ Contratado!':'❌ Falhou', res.ok?`${this.esc(p.nome)} assinou por ${anos} ano${anos>1?'s':''} (${this.fmtReais(neg.sal*1000)}/mês).`:res.msg, res.ok?'var(--lemon)':'var(--loss)');
          return false;
        }}],
    });
  },
  // atualiza o contador ao digitar no campo `campo`: fn(valor) → projeção
  ligarContador(el, campo, fn){
    const inp=el.querySelector('#flkm_'+campo), box=el.querySelector('[data-contador]'); if(!inp||!box) return;
    inp.oninput=()=>{ const v=parseFloat(String(inp.value).replace(',','.'))||0; box.innerHTML=this.contadorHTML(fn(v)); };
  },
  // aceitar/recusar oferta recebida (UI). Aceitar SEMPRE passa pelo modal de decisão.
  aceitarOfertaUI(pid, aceitar){
    if(aceitar) return this.decidirVendaUI(pid);
    this.responderOferta(pid, false);
    this.salvarSupabase(true); this.renderShell(); this.showTab('mercado');
  },
  /* ---------- CONFIANÇA: histórico + explicação (fórmula visível) ---------- */
  // toda mudança de confiança passa por aqui, pra o jogador ver o PORQUÊ
  mudarConfianca(d, motivo){
    if(this.confianca==null) this.confianca=this.CONF_INICIAL;
    const antes=this.confianca;
    this.confianca=Math.max(0,Math.min(100,this.confianca+d));
    const real=Math.round((this.confianca-antes)*10)/10;
    if(real){ if(!Array.isArray(this.histConf)) this.histConf=[];
      this.histConf.push({t:this.temporada||1, r:this.rodada, d:real, m:String(motivo||'')});
      if(this.histConf.length>12) this.histConf=this.histConf.slice(-12); }
    return real;
  },
  ROTULO_EXP:{favorito:'como favorito', ligeiro:'como ligeiro favorito', equilibrado:'em jogo equilibrado', azarao:'como azarão', impossivel:'como zebra'},
  limiarReuniao(){ return Math.min(90, this.corteDemissao()+15); },
  explicarConfiancaHTML(){
    const M=this.MATRIZ_CONF, f=v=>(v>0?'+':'')+v;
    const hist=(this.histConf||[]).slice(-5).reverse();
    return `<div class="conf-exp">
      <div class="conf-exp-h">O que mexe na confiança</div>
      <table class="conf-mat"><thead><tr><th class="l">Você era…</th><th>Vitória</th><th>Empate</th><th>Derrota</th></tr></thead><tbody>
        ${[['favorito','Favorito'],['equilibrado','Equilibrado'],['azarao','Azarão']].map(([k,l])=>`<tr><td class="l">${l}</td>${['v','e','d'].map(r=>`<td class="${M[k][r]>0?'b':M[k][r]<0?'r':''}">${f(M[k][r])}</td>`).join('')}</tr>`).join('')}
      </tbody></table>
      <div class="conf-exp-sub">Também contam a <b>meta da diretoria</b> no fim da temporada e as respostas na <b>coletiva</b>. Demissão se cair até <b>${this.corteDemissao()}</b>.</div>
      ${hist.length?`<div class="mf-lista">${hist.map(h=>`<div><b>${this.esc(h.m)}</b><span style="color:${h.d>0?'var(--lemon)':'var(--loss)'}">${f(h.d)}</span></div>`).join('')}</div>`:''}
    </div>`;
  },
  abrirExplicacaoConfianca(){
    this.modalFLK({titulo:'Segurança no cargo', corpoHTML:`<div class="mf">
        <div class="mf-kpis n2"><div class="mf-kpi"><small>Confiança</small><b>${Math.round(this.confianca??this.CONF_INICIAL)}/100</b></div>
          <div class="mf-kpi"><small>Demissão em</small><b style="color:var(--loss)">${this.corteDemissao()}</b></div></div>
        ${this.explicarConfiancaHTML()}</div>`,
      botoes:[{txt:'Entendido',tipo:'primary'}]});
  },

  /* ---------- REUNIÃO COM A DIRETORIA (§6.1 item 2) ----------
     Quando a confiança cai até a zona de alerta (corte + 15), o presidente chama
     uma reunião ANTES da demissão: 2 perguntas. Na 1ª a diretoria CONFERE a
     desculpa contra os fatos (força do elenco na série, nota recente do time) —
     honestidade vale. Na 2ª o treinador escolhe o plano (pedir prazo = ultimato). */
  checarReuniao(){
    if(this.demitido) return;
    const conf=this.confianca??this.CONF_INICIAL, lim=this.limiarReuniao();
    if(conf>lim+10) this._reuniaoFeita=false;              // saiu da crise: próxima crise tem reunião de novo
    if(conf<=lim && !this._reuniaoFeita && !this.ultimato){ this._reuniaoFeita=true; this.abrirReuniao(); }
  },
  fatosReuniao(){
    // compara com quem disputa a mesma tabela (grupo na Série D, a série inteira nas outras)
    const idxs=this.grupoDe(this.myTeam)||this.indicesDaDivisao(this.divisao);
    const ranking=[...idxs].sort((a,b)=>this.forcaDoTime(b)-this.forcaDoTime(a));
    const rank=ranking.indexOf(this.myTeam)+1, n=ranking.length;
    const notas=this.teams[this.myTeam]._notas5||[], media=Forma.media(notas);
    return {rank, n, elencoFraco:rank>Math.ceil(n/2), notaMedia:media, faseBoa:media!=null && media>=6.0};
  },
  VERBA_REUNIAO:{A:8e6,B:4e6,C:2e6,D:1e6},
  abrirReuniao(){
    const t=this.teams[this.myTeam], fatos=this.fatosReuniao(), lim=this.limiarReuniao();
    const verba=this.VERBA_REUNIAO[this.divisao]||1e6, f=v=>(v>0?'+':'')+v;
    const P1=[
      {perfil:'Elenco', txt:'O elenco não tem nível pra essa meta.', ok:fatos.elencoFraco, dOk:+4, dNao:-3,
        fato:`seu elenco é o ${fatos.rank}º mais forte de ${fatos.n} na ${this.grupoDe(this.myTeam)?'chave':'série'}`},
      {perfil:'Fase', txt:'É fase ruim. O time joga melhor do que os resultados mostram.', ok:fatos.faseBoa, dOk:+3, dNao:-3,
        fato:fatos.notaMedia!=null?`nota média recente do time: ${fatos.notaMedia.toFixed(1)} (precisa ≥ 6,0)`:'o time ainda não tem notas recentes'},
      {perfil:'Culpa', txt:'A responsabilidade é minha. Eu vou corrigir.', ok:true, dOk:+1, dNao:+1, fato:'a diretoria valoriza a franqueza'},
    ];
    const P2=[
      {perfil:'Prazo', txt:'Me deem 3 rodadas. Se não melhorar, eu mesmo saio.', ultimato:true, d:+6,
        selos:[{t:'cargo +6 agora',b:1},{t:`⚠️ em 3 rodadas precisa estar acima de ${lim}, senão demissão`,r:1}]},
      {perfil:'Reforços', txt:'Preciso de reforços. Libere verba pro mercado.', verba, d:-2,
        selos:[{t:`+${this.fmtReais(verba)} de verba`,b:1},{t:'cargo −2',r:1}]},
      {perfil:'Continuidade', txt:'O trabalho está certo. Vamos manter o caminho.', d:0, selos:[{t:'sem efeito',n:1}]},
    ];
    const tot={d:0};
    const topo=()=>`<div class="mf-top"><span class="col-mic">🤵</span><div><div class="mf-nome">Presidente do ${this.esc(t.nome)}</div>
        <div class="mf-sub">Reunião de emergência · Série ${this.divisao} · Rodada ${this.rodada}</div></div></div>
      <div class="mf-kpis n2"><div class="mf-kpi"><small>Confiança</small><b style="color:var(--loss)">${Math.round(this.confianca??this.CONF_INICIAL)}/100</b></div>
        <div class="mf-kpi"><small>Demissão em</small><b>${this.corteDemissao()}</b></div></div>`;
    const passo2=()=>({titulo:'🏛️ Reunião com a diretoria', fechavel:false,
      corpoHTML:`<div class="mf">${topo()}
        <div class="mf-destaque alerta"><small>Pergunta 2 de 2</small><b class="col-q">“E qual é o plano daqui pra frente?”</b></div>
        <div class="col-resps">${P2.map((r,i)=>`<button class="col-resp" data-resp="${i}"><small>${r.perfil}</small><span>“${this.esc(r.txt)}”</span>
          <em>${r.selos.map(x=>`<i class="${x.n?'n':x.b?'b':'r'}">${x.t}</i>`).join('')}</em></button>`).join('')}</div></div>`,
      botoes:[],
      aoAbrir:(el)=>el.querySelectorAll('[data-resp]').forEach(b=>b.onclick=()=>{
        const r=P2[+b.dataset.resp];
        if(r.d) tot.d+=this.mudarConfianca(r.d,'Reunião: '+r.perfil.toLowerCase());
        if(r.ultimato) this.ultimato={rodadaLimite:this.rodada+3, limiar:lim, temporada:this.temporada};
        if(r.verba){ t.saldo=(t.saldo||0)+r.verba; this.addExtrato('Verba da diretoria (reunião)', +r.verba); }
        this.salvarSupabase&&this.salvarSupabase(true); this.renderShell(); if(!this.liveState) this.showTab('escala');
        const msg=r.ultimato?`Você tem até a rodada ${this.ultimato.rodadaLimite} pra deixar a confiança acima de ${lim}.`
          : r.verba?`A diretoria liberou ${this.fmtReais(r.verba)} pro mercado. Use bem.`
          : 'A diretoria vai acompanhar de perto.';
        this.modalFLK({titulo:'Fim da reunião', corpoHTML:this.cartaoDecisao({
            destaque:{rotulo:'Resultado da reunião', titulo:`Confiança ${f(Math.round(tot.d))}`, desc:msg, tom:tot.d<0?'alerta':''},
            kpis:[{rotulo:'Confiança agora', valor:`${Math.round(this.confianca)}/100`},{rotulo:'Demissão em', valor:String(this.corteDemissao())}]}),
          botoes:[{txt:'Voltar ao trabalho',tipo:'primary'}]});
      })});
    this.modalFLK({titulo:'🏛️ Reunião com a diretoria', fechavel:false, fila:true,
      corpoHTML:`<div class="mf">${topo()}
        <p class="mf-fala">🤵 “Professor, os resultados preocupam. A diretoria quer entender o que está acontecendo.”</p>
        ${this.explicarConfiancaHTML()}
        <div class="mf-destaque alerta"><small>Pergunta 1 de 2</small><b class="col-q">“Por que os resultados pioraram?”</b></div>
        <div class="col-resps">${P1.map((r,i)=>`<button class="col-resp" data-resp="${i}"><small>${r.perfil}</small><span>“${this.esc(r.txt)}”</span>
          <em><i class="n">a diretoria confere: ${r.fato}</i>${r.dOk===r.dNao?`<i class="b">cargo ${f(r.dOk)}</i>`:`<i class="b">${f(r.dOk)} se for verdade</i><i class="r">${f(r.dNao)} se não for</i>`}</em></button>`).join('')}</div></div>`,
      botoes:[],
      aoAbrir:(el)=>el.querySelectorAll('[data-resp]').forEach(b=>b.onclick=()=>{
        const r=P1[+b.dataset.resp]; const d=r.ok?r.dOk:r.dNao;
        tot.d+=this.mudarConfianca(d,'Reunião: '+(r.ok?'argumento aceito':'desculpa não colou'));
        this.modalFLK(passo2());
      })});
  },

  /* ---------- DIAGNÓSTICO DE FIM DE TEMPORADA (§6.1 item 4) ----------
     Antes de virar a temporada: resultado + 3 dicas TIRADAS DA TEMPORADA (defesa,
     ataque, desgaste, vestiário, idade, caixa, disciplina…) + "o que muda agora".
     Tutorial disfarçado: ensina a ler o próprio time com números reais. */
  diagnosticoTemporada(){
    const eu=this.myTeam, t=this.teams[eu];
    const ordem=this.classificacao(), idx=ordem.findIndex(s=>s.i===eu), st=ordem[idx]||{j:0,v:0,e:0,d:0,gp:0,gc:0,pts:0};
    const j=Math.max(1,st.j), mediaGC=ordem.reduce((a,s)=>a+s.gc/Math.max(1,s.j),0)/Math.max(1,ordem.length);
    const mediaGP=ordem.reduce((a,s)=>a+s.gp/Math.max(1,s.j),0)/Math.max(1,ordem.length);
    const f1=v=>v.toFixed(2).replace('.',',');
    const onze=this.onzeDe(eu), ps=t.players;
    const dicas=[];
    // defesa
    const gcj=st.gc/j, amostra=st.j>=3;   // com menos de 3 jogos não dá pra tirar lição de gols
    if(amostra && mediaGC>0 && gcj>=mediaGC*1.2) dicas.push({sev:3+gcj/mediaGC, ic:'🧱', t:'Defesa vazada', txt:`Sua defesa levou ${st.gc} gols (${f1(gcj)} por jogo; a média da tabela foi ${f1(mediaGC)}). Reforce zaga e gol.`});
    else if(amostra && mediaGC>0 && gcj<=mediaGC*0.8) dicas.push({sev:0.5, ic:'🧱', t:'Defesa sólida', txt:`Só ${st.gc} gols sofridos (${f1(gcj)} por jogo). Mantenha a base da zaga.`, bom:true});
    // ataque
    const gpj=st.gp/j;
    if(amostra && mediaGP>0 && gpj<=mediaGP*0.8) dicas.push({sev:3+mediaGP/Math.max(0.1,gpj), ic:'🎯', t:'Ataque sem pontaria', txt:`O time marcou ${st.gp} gols (${f1(gpj)} por jogo; média ${f1(mediaGP)}). Busque um centroavante ou pontas.`});
    else if(amostra && mediaGP>0 && gpj>=mediaGP*1.2) dicas.push({sev:0.5, ic:'🎯', t:'Ataque afiado', txt:`${st.gp} gols marcados (${f1(gpj)} por jogo), acima da média. O ataque é o ponto forte.`, bom:true});
    // desgaste
    const enerMed=onze.length?onze.reduce((a,p)=>a+(p.energia||0),0)/onze.length:100;
    if(enerMed<60) dicas.push({sev:3+(60-enerMed)/10, ic:'🔋', t:'Elenco esgotado', txt:`O time titular terminou com ${Math.round(enerMed)}% de energia média. Tenha reservas à altura e use o 🔋 Descansados.`});
    // vestiário
    const insat=ps.filter(p=>Rating.moralDe(p)<40).length, morMed=this.moralMediaTime();
    if(insat>=3 || morMed<50) dicas.push({sev:2.5+insat/2, ic:'😤', t:'Vestiário tenso', txt:`${insat} jogador${insat===1?'':'es'} insatisfeito${insat===1?'':'s'} (moral média ${morMed}). Dê minutos a quem está parado ou negocie quem quer sair.`});
    // idade
    const idadeMed=onze.length?onze.reduce((a,p)=>a+(p.idade||25),0)/onze.length:25;
    if(idadeMed>=30) dicas.push({sev:2.5, ic:'👴', t:'Time envelhecido', txt:`A média de idade dos titulares é ${idadeMed.toFixed(1)} anos. Veteranos caem de rendimento e podem se aposentar — renove com jovens.`});
    // caixa
    const hist=(this.histClube||[]).filter(h=>h.temporada<(this.temporada||1)).slice(-1)[0];
    const saldoIni=hist?hist.saldo:null, saldo=t.saldo||0;
    if(saldoIni!=null && saldo<saldoIni*0.8) dicas.push({sev:2.5, ic:'💸', t:'Caixa encolheu', txt:`O caixa caiu de ${this.fmtReais(saldoIni)} para ${this.fmtReais(saldo)}. Segure a folha antes de contratar.`});
    if(saldo<0) dicas.push({sev:4, ic:'💸', t:'Caixa no vermelho', txt:`O clube terminou com ${this.fmtReais(saldo)}. Venda quem não joga ou peça empréstimo com cuidado.`});
    // disciplina
    const exp=ps.reduce((a,p)=>a+(p.expulsoes||0),0);
    if(exp>=4) dicas.push({sev:2, ic:'🟥', t:'Indisciplina', txt:`O elenco acumula ${exp} expulsões. Marcação "muito pesada" cobra caro — pegue mais leve.`});
    // destaque
    const destaque=ps.filter(p=>(p._qtdNotas||0)>=3).map(p=>({p,m:p._somaNotas/p._qtdNotas})).sort((a,b)=>b.m-a.m)[0];
    if(destaque) dicas.push({sev:0.3, ic:'⭐', t:'Destaque da temporada', txt:`${destaque.p.nome} teve nota média ${destaque.m.toFixed(1).replace('.',',')}${destaque.p.golsTemp?` e ${destaque.p.golsTemp} gols`:''}. Segure esse jogador.`, bom:true});
    // contratos vencendo e objetivos secundários
    const venc=ps.filter(p=>p.contratoMeses!=null && p.contratoMeses<=12);
    if(venc.length) dicas.push({sev:1.2, ic:'📝', t:'Contratos no fim', txt:`${venc.length} contrato${venc.length>1?'s vencem':' vence'} em até 12 meses${venc.length<=3?` (${venc.map(p=>p.nome.split(' ').slice(-1)[0]).join(', ')})`:''}. Decida quem renovar antes que saiam de graça.`});
    const sec=(this.objetivos&&this.objetivos.sec)||[], feitos=sec.filter(x=>x.feito).length;
    if(sec.length) dicas.push({sev:feitos?0.4:1, ic:'🎯', t:'Objetivos da temporada', txt:`${feitos} de ${sec.length} objetivos secundários cumpridos. Eles pagam prêmio — confira os novos na aba Campeonatos.`, bom:feitos>=2});
    dicas.sort((a,b)=>b.sev-a.sev);
    const tres=dicas.slice(0,3);
    while(tres.length<3){ const temAlerta=tres.some(x=>!x.bom);
      tres.push(temAlerta?{ic:'📋', t:'Resto do time', txt:'Fora isso, nenhum outro setor preocupou. Corrija o alerta acima e mantenha a base.', bom:true}
                        :{ic:'📋', t:'Temporada estável', txt:'Nenhum setor foi problema grave. Pequenos reforços pontuais bastam.', bom:true}); }
    // o que muda agora
    const minhaLiga=this.ligas&&this.ligas[this.divisao], dest=minhaLiga?this.destinosDaLiga(minhaLiga):{sobem:[],caem:[]};
    const sobe=dest.sobem.includes(eu), cai=(dest.caem||[]).includes(eu);
    const ORD=['A','B','C','D'], di=ORD.indexOf(this.divisao);
    const prox=sobe?ORD[Math.max(0,di-1)]:cai?ORD[Math.min(3,di+1)]:this.divisao;
    const obj=this.garantirObjetivos(), P=obj&&obj.principal;
    let metaOk=null; if(P){ metaOk = P.id==='ficar_a' ? !cai : sobe; }
    const folha=ps.reduce((a,p)=>a+(p.salario||0),0);
    const vencem=ps.filter(p=>p.contratoMeses!=null && p.contratoMeses<=12).length;
    const muda=[
      {a:'Divisão', b:sobe?`⬆️ Série ${prox} (acesso!)`:cai?`🔻 Série ${prox} (rebaixado)`:`Série ${prox} (permanece)`},
      P?{a:'Meta da diretoria', b:`${metaOk?'✅ cumprida':'❌ não cumprida'} · cargo ${metaOk?'+'+P.confOk:P.confFail}${metaOk?` · +${this.fmtReais(P.premio)}`:''}`}:null,
      {a:'Folha salarial', b:`${this.fmtReais(folha*1000)}/mês`},
      vencem?{a:'Contratos vencendo', b:`${vencem} jogador${vencem>1?'es':''} com contrato de até 12 meses`}:null,
    ].filter(Boolean);
    return {pos:idx+1, n:ordem.length, st, dicas:tres, muda, sobe, cai, prox};
  },
  abrirDiagnostico(){
    const d=this.diagnosticoTemporada(), t=this.teams[this.myTeam], st=d.st;
    const sg=st.gp-st.gc;
    this.modalFLK({titulo:`📋 Balanço da temporada ${this.temporada}`, fechavel:true,
      corpoHTML:this.cartaoDecisao({
        topo:{escudo:this.escudoHTML(t,48), nome:this.esc(t.nome), sub:`Série ${this.divisao} · ${d.pos}º de ${d.n}`},
        destaque:{rotulo:'Campanha', titulo:`${st.pts} pts · ${st.v}V ${st.e}E ${st.d}D`, desc:`${st.gp} gols marcados, ${st.gc} sofridos (saldo ${sg>0?'+':''}${sg})`, tom:d.cai?'alerta':''},
        extraHTML:`<div class="diag-h">3 lições da temporada</div>
          <div class="diag-dicas">${d.dicas.map(x=>`<div class="diag-dica ${x.bom?'bom':''}"><span>${x.ic}</span><div><b>${x.t}</b><p>${this.esc(x.txt)}</p></div></div>`).join('')}</div>
          <div class="diag-h">O que muda agora</div>
          <div class="mf-lista">${d.muda.map(m=>`<div><b>${m.a}</b><span>${m.b}</span></div>`).join('')}</div>`,
      }),
      botoes:[{txt:`Começar temporada ${(this.temporada||1)+1} ▸`, tipo:'primary', onClick:()=>this.seguirNoModal(()=>{
        // quem vai se aposentar é anunciado antes; depois, janela de renovações; depois vira
        this.decidirAposentadorias();
        this.mostrarAposentadorias(()=>this.abrirRenovacoes(()=>this.novaTemporadaCompleta()));
      })}]});
  },

  /* ====================================================================
     RENOVAÇÃO DE CONTRATO (§6.1 item 8) — na virada da temporada, quem está
     no ÚLTIMO ANO (contratoMeses ≤ 12) pede salário + prazo conforme a
     temporada que fez (nota), a idade e a moral. Renovar pelo pedido,
     contrapropor ou dispensar (sai de graça pra outro clube). O contador
     mostra a folha nova e quantos meses o caixa aguenta.
     A cada virada todos os contratos perdem 12 meses; a IA renova os dela.
     ==================================================================== */
  vencendo(ti){ return this.teams[ti].players.filter(p=>p.contratoMeses!=null && p.contratoMeses<=12 && !this.vaiSeAposentar(p)); },
  pedidoRenovacao(p){
    const nota=p._qtdNotas>0 ? p._somaNotas/p._qtdNotas : null;
    let f = nota==null?1.0 : nota>=7?1.35 : nota>=6.5?1.2 : nota>=6?1.1 : 1.0;
    if((p.idade||0)>=32) f*=0.9;                          // veterano aceita menos
    const m=Rating.moralDe(p);
    if(m<40) f*=1.15;                                     // insatisfeito só fica ganhando mais
    // base: o que ganha hoje ou 90% do mercado pela força atual (quem evoluiu pede pra subir)
    const sal=Math.max(3, Math.round(Math.max(p.salario||0, this.salarioMercado(p)*0.9)*f));
    const anos=(p.idade||25)<=25?3:(p.idade||25)<=30?2:1;
    return {sal, anos, nota, exigente:m<65};
  },
  // aceita contraproposta? quem está contente topa até −10%, o resto só −3%
  aceitaContraRenovacao(p, sal){
    const ped=this.pedidoRenovacao(p);
    return sal>=Math.round(ped.sal*(ped.exigente?0.97:0.9));
  },
  // folha mensal líquida (patrocínio + bilheteria de ~2 jogos em casa − folha − parcela)
  saldoMensal(deltaFolhaMensal){
    const i=this.myTeam;
    const rec=this.patrocinioMensal(i)+this.rendaBilheteria(i,null)*2;
    const parcela=(this.emprestimo&&this.emprestimo.parcela)||0;
    return Math.round(rec-(this.folhaDe(i)+(deltaFolhaMensal||0))-parcela);
  },
  contadorMesesHTML(deltaFolhaMensal){
    const caixa=this.teams[this.myTeam].saldo||0, liq=this.saldoMensal(deltaFolhaMensal), R=v=>this.fmtReais(v);
    const folha=this.folhaDe(this.myTeam)+(deltaFolhaMensal||0);
    const meses = liq>=0 ? null : Math.max(0,Math.floor(caixa/(-liq)));
    const fala = liq>=0 ? `As receitas cobrem essa folha (sobra ${R(liq)} por mês).`
      : meses<=3 ? `Perigo: com essa folha o caixa dura só ~${meses} ${meses===1?'mês':'meses'}.`
      : `Com essa folha o caixa dura ~${meses} meses (perde ${R(-liq)} por mês).`;
    return `<div class="contador ${liq<0&&meses<=3?'alerta':''}">
      <div class="contador-top"><span class="col-mic">🧮</span><div><div class="contador-nome">Seu contador</div><div class="contador-fala">“${fala}”</div></div></div>
      <div class="mf-kpis"><div class="mf-kpi"><small>Folha nova</small><b>${R(folha)}/mês</b></div>
        <div class="mf-kpi"><small>Saldo por mês</small><b style="color:${liq<0?'var(--loss)':'var(--lemon)'}">${liq>=0?'+':''}${R(liq)}</b></div>
        <div class="mf-kpi"><small>Caixa dura</small><b style="color:${meses!=null&&meses<=3?'var(--loss)':'var(--lemon)'}">${meses==null?'∞':'~'+meses+' meses'}</b></div></div>
    </div>`;
  },
  // janela de renovações: decisões = {pid: {acao:'renovar'|'dispensar', sal, anos}}
  abrirRenovacoes(aoConcluir, decisoes){
    const t=this.teams[this.myTeam], lista=this.vencendo(this.myTeam);
    if(!lista.length) return aoConcluir();
    const dec=decisoes||{};
    // efeito na folha: renovado troca o salário; dispensado sai da folha
    const deltaFolha=lista.reduce((a,p)=>{ const d=dec[p.pid]; if(!d) return a;
      return a + (d.acao==='dispensar' ? -(p.salario||0) : (d.sal-(p.salario||0)))*1000; },0);
    const faltam=lista.filter(p=>!dec[p.pid]).length;
    const onze=new Set(this.onzeDe(this.myTeam).map(p=>p.numero));
    const linhas=lista.map(p=>{ const ped=this.pedidoRenovacao(p), d=dec[p.pid];
      const status=!d?'':d.acao==='dispensar'?'<span class="ren-st r">dispensado</span>':`<span class="ren-st b">renovado · ${this.fmtReais(d.sal*1000)} · ${d.anos}a</span>`;
      return `<div class="ren-row ${d?'ok':''}">
        <div class="ren-id"><b>${this.esc(p.nome)}</b>${onze.has(p.numero)?' <span class="tr-badge t">T</span>':''}
          <small>${Motor.melhorGeral(p).pos} · ${p.idade} anos · força ${p.forca}${ped.nota!=null?` · nota ${ped.nota.toFixed(1)}`:''}</small>
          <small>Hoje ${this.fmtReais((p.salario||0)*1000)}/mês → pede <b>${this.fmtReais(ped.sal*1000)}/mês</b> por ${ped.anos} ano${ped.anos>1?'s':''}${ped.exigente?' · <i>exigente</i>':''}</small>
          ${status}</div>
        <div class="ren-acoes">
          <button class="mini-btn" data-ren="ok" data-pid="${p.pid}" title="Renovar pelo pedido">✓ Renovar</button>
          <button class="mini-btn ghost" data-ren="contra" data-pid="${p.pid}" title="Contrapropor salário">↺ Contrapropor</button>
          <button class="mini-btn ghost" data-ren="fora" data-pid="${p.pid}" title="Deixar sair de graça">✕ Dispensar</button></div>
      </div>`; }).join('');
    this.modalFLK({titulo:'📝 Janela de renovações', fechavel:false,
      corpoHTML:`<div class="mf">
        <div class="mf-destaque"><small>Fim de contrato</small><b>${lista.length} jogador${lista.length>1?'es':''} no último ano</b>
          <span>Quem não for renovado sai de graça na virada da temporada.</span></div>
        ${this.contadorMesesHTML(deltaFolha)}
        <div class="ren-lista">${linhas}</div></div>`,
      botoes:[{txt:'Renovar todos pelo pedido', tipo:'sm', onClick:()=>{
          lista.forEach(p=>{ if(!dec[p.pid]){ const ped=this.pedidoRenovacao(p); dec[p.pid]={acao:'renovar', sal:ped.sal, anos:ped.anos}; } });
          this.abrirRenovacoes(aoConcluir, dec); return true; }},
        {txt:faltam?`Decida ${faltam} contrato${faltam>1?'s':''}`:'Confirmar e virar a temporada ▸', tipo:faltam?'sm':'primary', onClick:()=>{
          if(faltam) return true;
          this.aplicarRenovacoes(dec); return this.seguirNoModal(aoConcluir); }}],
      aoAbrir:(el)=>el.querySelectorAll('[data-ren]').forEach(b=>b.onclick=()=>{
        const p=t.players.find(x=>x.pid===+b.dataset.pid); if(!p) return;
        const ped=this.pedidoRenovacao(p);
        if(b.dataset.ren==='ok'){ dec[p.pid]={acao:'renovar', sal:ped.sal, anos:ped.anos}; return this.abrirRenovacoes(aoConcluir, dec); }
        if(b.dataset.ren==='fora'){ dec[p.pid]={acao:'dispensar'}; return this.abrirRenovacoes(aoConcluir, dec); }
        this.modalFLK({titulo:`↺ Contraproposta a ${this.esc(p.nome)}`, fechavel:false,
          corpoHTML:this.cartaoDecisao({destaque:{rotulo:'Pedido do jogador', titulo:`${this.fmtReais(ped.sal*1000)}/mês por ${ped.anos} ano${ped.anos>1?'s':''}`,
              desc:ped.exigente?'Ele está exigente (moral baixa): não deve aceitar muito menos.':'Ele está contente no clube: pode aceitar um pouco menos.'}}),
          campos:[{id:'sal', label:'Sua oferta (em mil por mês)', tipo:'number', valor:String(Math.round(ped.sal*0.92))}],
          botoes:[{txt:'Voltar', tipo:'sm', onClick:()=>{ this.abrirRenovacoes(aoConcluir, dec); return true; }},
            {txt:'Enviar', tipo:'primary', onClick:(v)=>{
              const sal=Math.round(+String(v.sal).replace(',','.'))||0;
              if(this.aceitaContraRenovacao(p, sal)){ dec[p.pid]={acao:'renovar', sal, anos:ped.anos}; this.abrirRenovacoes(aoConcluir, dec); }
              else this.avisoFLK('❌ Não aceitou', `${this.esc(p.nome)} quer ${this.fmtReais(ped.sal*1000)}/mês. Renove pelo pedido ou dispense.`, 'var(--loss)', {onClose:()=>this.abrirRenovacoes(aoConcluir, dec)});
              return true; }}]});
      })});
  },
  // aplica as decisões: renovado ganha salário/prazo; dispensado sai de graça pra um clube da IA
  aplicarRenovacoes(dec){
    const t=this.teams[this.myTeam];
    Object.keys(dec).forEach(pid=>{ const d=dec[pid], p=t.players.find(x=>x.pid===+pid); if(!p) return;
      if(d.acao==='renovar'){ p.salario=d.sal; p.contratoMeses=(p.contratoMeses||0)+d.anos*12;
        p.moral=Math.min(100,Rating.moralDe(p)+5); }
      else this.liberarJogador(p);
    });
    this.escalarSeIncompleto();
  },
  // jogador sai de graça: vai pra um clube da IA da mesma série com o menor elenco
  liberarJogador(p){
    const div=this.teams[this.myTeam].divisao;
    const cand=this.teams.map((t,i)=>({t,i})).filter(o=>o.i!==this.myTeam && o.t.divisao===div).sort((a,b)=>a.t.players.length-b.t.players.length);
    const dest=cand[0]?cand[0].i:this.teams.findIndex((t,i)=>i!==this.myTeam);
    const saldoDest=this.teams[dest].saldo;
    const r=this.executarTransferencia(p.pid, dest, 0);
    this.teams[dest].saldo=saldoDest;
    if(r.ok){ r.jogador.contratoMeses=24; this.addExtrato('Saída sem custo: '+p.nome+' → '+this.teams[dest].abrev, 0); }
    return r;
  },
  escalarSeIncompleto(){ if(this.onzeDe(this.myTeam).length<11) this.escalarMelhor(); },
  // virada: todos perdem 12 meses; a IA renova o que venceu (+24)
  envelhecerContratos(){
    this.teams.forEach((t,ti)=>t.players.forEach(p=>{
      if(p.contratoMeses==null) p.contratoMeses=24;
      p.contratoMeses=Math.max(0,p.contratoMeses-12);
      if(p.contratoMeses<=0 && ti!==this.myTeam){ p.contratoMeses=24; p.salario=this.salarioMercado(p); }   // IA renova pelo mercado
    }));
    // no meu time, contrato zerado sem decisão (não deveria acontecer) ganha 1 ano automático
    this.teams[this.myTeam].players.forEach(p=>{ if(p.contratoMeses<=0) p.contratoMeses=12; });
  },

  /* ====================================================================
     APOSENTADORIA DE VETERANOS (§6.1 item 9) + IDADE QUE AVANÇA
     Na virada, cada jogador de 33+ pode parar (chanceAposentadoria: 10% aos
     33 → 85% aos 37+). Quem vai parar é anunciado ANTES da janela de
     renovações. Cada aposentado abre vaga pra um GAROTO DA BASE do clube
     (17–18 anos, mesmo setor, mais fraco hoje e com potencial), gerado pelo
     jogo e salvo por inteiro no save (v11). Depois todo mundo faz +1 ano.
     ==================================================================== */
  decidirAposentadorias(){
    const set=new Set();
    this.teams.forEach(t=>t.players.forEach(p=>{ const c=this.chanceAposentadoria(p); if(c>0 && Math.random()<c) set.add(p.pid); }));
    this._aposentando=set; return set;
  },
  vaiSeAposentar(p){ return !!(this._aposentando && this._aposentando.has(p.pid)); },
  // modal (padrão FLK) com os meus que vão parar + os nomes fortes da liga
  mostrarAposentadorias(seguir){
    const set=this._aposentando||new Set(), meus=this.teams[this.myTeam].players.filter(p=>set.has(p.pid));
    const liga=[]; this.teams.forEach((t,ti)=>{ if(ti!==this.myTeam) t.players.forEach(p=>{ if(set.has(p.pid)) liga.push({p,t}); }); });
    liga.sort((a,b)=>b.p.forca-a.p.forca);
    if(!meus.length) return seguir();
    this.modalFLK({titulo:'👴 Fim de carreira', fechavel:false,
      corpoHTML:this.cartaoDecisao({
        destaque:{rotulo:'Seu elenco', titulo:`${meus.length} jogador${meus.length>1?'es vão':' vai'} pendurar as chuteiras`,
          desc:`No lugar de cada um, sobe um garoto da base. Veteranos que param não entram na janela de renovações.`},
        lista:meus.map(p=>({a:this.esc(p.nome), b:`${p.idade} anos · ${Motor.melhorGeral(p).pos} · força ${p.forca} · ${p.gols||0} gols na carreira`})),
        extraHTML:liga.length?`<div class="diag-h">Na liga também param</div><div class="mf-lista">${liga.slice(0,3).map(o=>`<div><b>${this.esc(o.p.nome)}</b><span>${this.esc(o.t.nome)} · ${o.p.idade} anos</span></div>`).join('')}</div>`:'',
      }),
      botoes:[{txt:'Seguir ▸', tipo:'primary', onClick:()=>this.seguirNoModal(seguir)}]});
  },
  proximoPidGerado(){
    let min=0; this.teams.forEach(t=>t.players.forEach(p=>{ if(p.pid<min) min=p.pid; }));
    return Math.min(min, this._ultPidGerado||0)-1;
  },
  // garoto da base: modelo = um jogador do mesmo setor na mesma série, 18% mais fraco + ruído
  gerarJovem(ti, setor){
    const t=this.teams[ti];
    const pool=[]; this.teams.forEach(x=>{ if(x.divisao===t.divisao) x.players.forEach(p=>{ if(p.setorNat===setor && p.attrs && (p.idade||25)>=20) pool.push(p); }); });
    if(!pool.length) this.teams.forEach(x=>x.players.forEach(p=>{ if(p.attrs) pool.push(p); }));
    const m=pool[Math.floor(Math.random()*pool.length)], r=(a,b)=>a+Math.random()*(b-a);
    const attrs={}; for(const a in m.attrs) attrs[a]=Math.max(1,Math.min(99,Math.round(m.attrs[a]*0.82+r(-4,4))));
    const ovModelo=Motor.melhorGeral(m).ov;
    const nomes=this.teams.flatMap(x=>x.players).filter(p=>p.nome && p.nome.includes(' '));
    const pri=nomes[Math.floor(Math.random()*nomes.length)].nome.split(' ')[0];
    const sob=nomes[Math.floor(Math.random()*nomes.length)].nome.split(' ').slice(-1)[0];
    const usados=new Set(t.players.map(p=>p.numero)); let numero=1; while(usados.has(numero)) numero++;
    const pid=this.proximoPidGerado(); this._ultPidGerado=pid;
    const p=this.jogadorDeGerado({pid, nome:`${pri} ${sob}`, numero, setorNat:setor, idade:17+Math.floor(Math.random()*2), base:attrs,
      potential:Math.round(ovModelo*(1.0+Math.random()*0.18)), talento:3+Math.floor(Math.random()*3),
      salario:Math.max(5,Math.round((m.salario||20)*0.4)), contratoMeses:36, valor:Math.max(0.1,+((m.valor||1)*0.5).toFixed(1)),
      altura:m.altura, peso:m.peso, peDominante:m.peDominante, peFraco:m.peFraco});
    Evolucao.inicializar(p);
    p.salario=Math.max(3, Math.round(this.salarioMercado(p)*0.7));   // garoto ganha abaixo do mercado
    return p;
  },
  // monta o objeto de jogador a partir dos dados salvos de um gerado (dado NÃO confiável: saneia)
  jogadorDeGerado(g){
    let fonte=g && (g.base||g.attrs);
    if(Array.isArray(fonte)){ const o={}; ATTR_ORDEM.forEach((a,i)=>{ o[a]=fonte[i]; }); fonte=o; }   // v12: base compacta em lista   // v12: 'base' = atributos de quando subiu (o save guarda só a evolução)
    if(!g || !(+g.pid<0) || !fonte || typeof fonte!=='object') return null;
    const attrs={}; for(const a in fonte){ const v=+fonte[a]; if(isFinite(v)) attrs[a]=Math.max(0,Math.min(100,v)); }
    const setor=['GK','DEF','MEI','ATQ'].includes(g.setorNat)?g.setorNat:'MEI';
    const p={nome:String(g.nome||'Garoto da Base').slice(0,40), numero:Math.max(1,Math.min(99,+g.numero||1)), pid:+g.pid, setorNat:setor,
      energia:100, idade:Math.max(15,Math.min(45,+g.idade||18)), valor:+g.valor||0.5, salario:Math.max(1,+g.salario||10),
      contratoMeses:Math.max(0,+g.contratoMeses||36), pais:'BR', jogos:0, gols:0, expulsoes:0, lesoesTemporada:0,
      altura:g.altura, peso:g.peso, peDominante:g.peDominante, peFraco:g.peFraco, foto:null, attrs,
      potential:+g.potential||null, talento:Math.max(1,Math.min(5,+g.talento||3)), aVenda:false, moral:70, _ovBase:null, _gerado:true};
    if(g.base) p._attrsBase={...attrs};   // saves v11 (attrs já evoluídos) seguem no formato completo
    p.forca=Math.max(...Object.keys(PESOS_POS).map(pos=>Motor.overallEm({attrs},pos)));
    return p;
  },
  dadosGerado(p){ return {pid:p.pid, nome:p.nome, numero:p.numero, setorNat:p.setorNat, idade:p.idade, ...(p._attrsBase?{base:ATTR_ORDEM.map(a=>p._attrsBase[a]??0)}:{attrs:p.attrs}), potential:p.potential,
    talento:p.talento, salario:p.salario, contratoMeses:p.contratoMeses, valor:p.valor, altura:p.altura, peso:p.peso, peDominante:p.peDominante, peFraco:p.peFraco}; },
  // aplica na virada: tira os aposentados, sobe um garoto da base no lugar de cada um
  aplicarAposentadorias(){
    const set=this._aposentando||this.decidirAposentadorias();
    const rel={meus:[], base:[], total:0};
    this.teams.forEach((t,ti)=>{
      const sai=t.players.filter(p=>set.has(p.pid)); if(!sai.length) return;
      sai.forEach(p=>{
        t.players.splice(t.players.indexOf(p),1); rel.total++;
        if(this.cfg[ti]){ delete this.cfg[ti].posEscala[p.numero]; delete this.cfg[ti].roleEscala[p.numero]; }
        const j=this.gerarJovem(ti, p.setorNat); t.players.push(j);
        if(ti===this.myTeam){ rel.meus.push(p); rel.base.push(j); if(this.cfg[ti]) this.cfg[ti].posEscala[j.numero]='BANCO'; }
      });
      if(ti!==this.myTeam) this.cfg[ti]=this.cfgInicial(t);
    });
    this._aposentando=null;
    this.escalarSeIncompleto();
    return rel;
  },
  envelhecerJogadores(){ this.teams.forEach(t=>t.players.forEach(p=>{ p.idade=(p.idade||25)+1; })); },

  // roda fn a partir de um botão de modal: mantém aberto só se fn abriu OUTRO modal
  seguirNoModal(fn){ const m0=document.getElementById('flkModal'), a=m0&&m0.dataset.tok; fn(); const m1=document.getElementById('flkModal'); return !!(m1 && m1.dataset.tok!==a); },

  /* ====================================================================
     LEILÃO (§6.1 item 11) — quando 2+ clubes querem o MESMO jogador meu à
     venda, abre um leilão de 3 rodadas: a cada rodada os clubes podem cobrir
     (+5–12%, até 140% do valor e dentro do caixa deles) ou desistir. Você
     aceita o maior lance quando quiser, espera ou recusa todos; no fim do
     prazo, decide. Leilões e propostas vão pro save.
     ==================================================================== */
  CHANCE_LEILAO:0.4, RODADAS_LEILAO:3, LEILAO_INICIO:0.6,
  // leilão rápido pelo card do jogador: abre na hora com os clubes que têm caixa;
  // o lance inicial é 60% do valor real (os demais entram entre 60% e 70%)
  leilaoRapido(pid){
    const t=this.teams[this.myTeam], p=t.players.find(x=>x.pid===pid); if(!p) return;
    if(this.leilaoDe(pid)) return this.verLeilaoUI(pid);
    if(!this.podeRevender(p)) return this.avisoFLK('⏳ Recém-contratado', `${this.esc(p.nome)} acabou de chegar: dá pra leiloar a partir da rodada ${this.rodadaLiberaRevenda(p)}.`, '#e8c547');
    const vm=this.valorMercadoReais(p), ini=vm*this.LEILAO_INICIO;
    const cands=this.teams.map((x,i)=>({t:x,i})).filter(o=>o.i!==this.myTeam && (o.t.saldo||0)>=ini);
    if(cands.length<2) return this.avisoFLK('Sem interessados','Nenhum clube tem caixa pra disputar esse jogador agora. Tente anunciar à venda.','var(--loss)');
    this.ofertasRecebidas=(this.ofertasRecebidas||[]).filter(o=>o.pid!==pid);
    const l=this.abrirLeilao(p, cands, vm, this.LEILAO_INICIO);
    p.aVenda=true; l.avisadoInicio=true;
    this.salvarSupabase(true); this.renderMercado();
    this.verLeilaoUI(pid);
  },
  leilaoDe(pid){ return (this.leiloes||[]).find(l=>l.pid===pid && l.status==='aberto'); },
  maiorLance(l){ return [...l.lances].sort((a,b)=>b.valor-a.valor)[0]; },
  abrirLeilao(p, cands, vm, piso){
    if(!this.leiloes) this.leiloes=[];
    const n=Math.min(cands.length, 2+Math.floor(Math.random()*3));   // 2 a 4 clubes
    const esc=[...cands].sort(()=>Math.random()-0.5).slice(0,n);
    // piso (leilão rápido): 1º lance exatamente no piso, demais até +10%; senão 75%–110% do valor
    const lances=esc.map((c,k)=>({ti:c.i, nome:c.t.nome, fora:false, valor: piso!=null
      ? Math.round(vm*(k===0?piso:piso+Math.random()*0.1)/this.passoValor(vm))*this.passoValor(vm)
      : Math.round(vm*(0.75+Math.random()*0.35)/this.passoValor(vm))*this.passoValor(vm)}));
    const l={pid:p.pid, nome:p.nome, lances, rodadas:this.RODADAS_LEILAO, status:'aberto', vm};
    this.leiloes.push(l); return l;
  },
  // uma rodada de lances: cada clube cobre, mantém ou desiste
  rodadaLeilao(l){
    const ativos=l.lances.filter(x=>!x.fora);
    ativos.forEach(x=>{
      const top=this.maiorLance(l);
      if(x===top) return;
      const r=Math.random();
      if(r<0.2 && ativos.filter(y=>!y.fora).length>1){ x.fora=true; return; }
      if(r<0.75){
        // passo de arredondamento proporcional ao valor: com R$ 100 mil fixos, +5% num jogador
        // de R$ 400 mil arredondava pro MESMO lance (achado com a economia de 06/10/2026)
        const passo=this.passoValor(top.valor);
        const novo=Math.max(top.valor+passo, Math.round(top.valor*(1.05+Math.random()*0.07)/passo)*passo);
        const teto=Math.min(l.vm*1.4, (this.teams[x.ti].saldo||0));
        if(novo<=teto) x.valor=novo; else x.fora=true;
      }
    });
    l.rodadas=Math.max(0,l.rodadas-1);
    if(l.rodadas===0) l.status='decidir';
  },
  tickLeiloes(){
    (this.leiloes||[]).forEach(l=>{
      const p=this.teams[this.myTeam].players.find(x=>x.pid===l.pid);
      if(!p){ l.status='cancelado'; return; }
      if(l.status==='aberto') this.rodadaLeilao(l);   // roda ANTES de abrir leilões novos (gerarOfertasIA)
    });
    this.leiloes=(this.leiloes||[]).filter(l=>l.status==='aberto'||l.status==='decidir');
  },
  fecharLeilao(pid, aceitar){
    const l=(this.leiloes||[]).find(x=>x.pid===pid && (x.status==='aberto'||x.status==='decidir')); if(!l) return {ok:false,msg:'Leilão não encontrado.'};
    l.status=aceitar?'vendido':'recusado';
    this.leiloes=this.leiloes.filter(x=>x!==l);
    if(!aceitar) return {ok:true, msg:'Você recusou todos os lances.'};
    const top=this.maiorLance(l);
    return this.executarTransferencia(pid, top.ti, top.valor);
  },
  // modal de decisão do leilão (padrão FLK)
  verLeilaoUI(pid, op){
    op=op||{};
    const l=(this.leiloes||[]).find(x=>x.pid===pid); if(!l) return;
    const t=this.teams[this.myTeam], p=t.players.find(x=>x.pid===pid); if(!p) return;
    const top=this.maiorLance(l), caixa=t.saldo||0, pct=Math.round(top.valor/l.vm*100);
    const pos=this.posDe(this.myTeam,p.numero), titular=pos!=='BANCO'&&pos!=='FORA';
    const ordem=[...l.lances].sort((a,b)=>b.valor-a.valor);
    const fim=()=>{ this.salvarSupabase(true); this.renderShell(); if(!op.fila) this.showTab('mercado'); };
    this.modalFLK({fila:!!op.fila, titulo:l.status==='decidir'?'🔨 Leilão encerrado':`🔨 Leilão por ${this.esc(p.nome)}`,
      corpoHTML:this.cartaoDecisao({
        destaque:{rotulo:l.status==='decidir'?'Prazo acabou — decida':`${l.rodadas} rodada${l.rodadas===1?'':'s'} de lances pela frente`,
          titulo:`Maior lance: ${this.fmtReais(top.valor)}`, desc:`${this.esc(top.nome)} · ${ordem.filter(x=>!x.fora).length} clube${ordem.filter(x=>!x.fora).length===1?'':'s'} na disputa`},
        lista:ordem.map(x=>({a:`${x===top?'🥇 ':''}${this.esc(x.nome)}`, b:x.fora?'desistiu':this.fmtReais(x.valor)})),
        kpis:[{rotulo:'Maior lance', valor:this.fmtReais(top.valor), cor:pct>=100?'var(--lemon)':'#e8c547'},
              {rotulo:'Valor de mercado', valor:this.fmtReais(l.vm)},
              {rotulo:'Caixa depois', valor:this.fmtReais(caixa+top.valor), cor:'var(--lemon)'},
              {rotulo:'Lance × valor', valor:pct+'%'}],
        aviso:titular?`⚠️ ${this.esc(p.nome.split(' ')[0])} é titular e sai da escalação se você vender.`:'',
        extraHTML:this.impactoVendaHTML(pid),
      }),
      botoes:[
        {txt:'Recusar todos', tipo:'sm', onClick:()=>{ this.fecharLeilao(pid,false); p.aVenda=false; fim(); }},
        ...(l.status==='aberto'?[{txt:'Esperar mais lances', tipo:'sm'}]:[]),
        {txt:`Vender por ${this.fmtReais(top.valor)}`, tipo:'primary', onClick:()=>{
          const r=this.fecharLeilao(pid,true); fim();
          this.avisoFLK(r.ok?'✅ Vendido no leilão':'❌ Não deu', r.msg, r.ok?'var(--lemon)':'var(--loss)'); }},
      ]});
  },
  // avisos pós-rodada: leilão novo (disputa começou) e leilão encerrado (decidir)
  avisarLeiloes(){
    (this.leiloes||[]).forEach(l=>{
      if(l.status==='decidir' && !l.avisadoFim){ l.avisadoFim=true; this.verLeilaoUI(l.pid,{fila:true}); }
      else if(l.status==='aberto' && !l.avisadoInicio){ l.avisadoInicio=true; this.verLeilaoUI(l.pid,{fila:true}); }
    });
  },
  sanearLeiloes(v){
    if(!Array.isArray(v)) return [];
    return v.filter(l=>l && isFinite(+l.pid) && Array.isArray(l.lances) && l.lances.length && (l.status==='aberto'||l.status==='decidir')).map(l=>({
      pid:+l.pid, nome:String(l.nome||'').slice(0,40), rodadas:Math.max(0,Math.min(5,+l.rodadas||0)), status:l.status, vm:Math.max(0,+l.vm||0),
      avisadoInicio:!!l.avisadoInicio, avisadoFim:!!l.avisadoFim,
      lances:l.lances.filter(x=>x && isFinite(+x.ti) && this.teams[+x.ti]).map(x=>({ti:+x.ti, nome:String(x.nome||'').slice(0,40), valor:Math.max(0,+x.valor||0), fora:!!x.fora}))
    })).filter(l=>l.lances.length);
  },

  /* ---------- RECADO DO PRESIDENTE (a cada rodada) ----------
     Mesmo cartão das boas-vindas: frase sobre o próximo jogo, meta da
     diretoria, caixa e confiança. Último da fila pós-rodada → Formação. */
  abrirRecadoPresidente(){
    const t=this.teams[this.myTeam]; if(!t) return;
    const adv=this.proximoAdversario(), obj=this.garantirObjetivos(), P=obj&&obj.principal;
    const conf=Math.round(this.confianca??this.CONF_INICIAL), humor=this.humorDiretoria();
    const stP=obj&&obj.principalStatus, cls=this.classificacao(), pos=cls.findIndex(s=>s.i===this.myTeam)+1;
    const elim=this.eliminacaoSerieD();
    this.modalFLK({fila:true, titulo:'🤵 Recado do presidente', corpoHTML:this.cartaoDecisao({classe:'tut-bv',
        topo:{escudo:this.escudoHTML(t,48), nome:this.esc(t.nome),
          sub:adv?`Rodada ${this.rodada+1} · próximo: ${this.esc(this.teams[adv.ti].nome)} (${adv.casa?'em casa':'fora'})`:`Rodada ${this.rodada+1} · sem jogo nesta rodada`},
        fala:`🤵 “${this.esc(this.falaPresidenteAtual())}”`,
        destaque:P?{rotulo:'Meta da diretoria', titulo:this.esc(P.titulo), desc:`${this.esc(P.desc)}${elim?` · ${this.esc(this.textoEliminacao(elim))}`:(pos>0?` · hoje: ${pos}º na tabela`:'')}${stP&&stP!=='aberto'?` · ${stP==='cumprido'?'✅ cumprida':'❌ falhou'}`:''}`}:null,
        kpis:[{rotulo:'Caixa', valor:this.fmtReais(t.saldo||0), cor:(t.saldo||0)<0?'var(--loss)':null},
              {rotulo:'Confiança', valor:`${conf}/100 · ${humor.txt}`, cor:humor.cor}],
      }),
      botoes:[{txt:'Ir para a formação ▸', tipo:'primary', onClick:()=>{ this.showTab('escala'); window.scrollTo(0,0); }}]});
  },

  /* ---------- PEDIR DEMISSÃO ---------- */
  pedirDemissaoUI(){
    const t=this.teams[this.myTeam]; if(!t) return;
    if(this.liveState && this.liveState.playing) return this.avisoFLK('Partida em andamento','Termine a rodada antes de pedir demissão.');
    const car=this.garantirCarreira();
    this.modalFLK({titulo:'🚪 Pedir demissão?', corpoHTML:this.cartaoDecisao({
        topo:{escudo:this.escudoHTML(t,48), nome:this.esc(t.nome), sub:`Série ${this.divisao} · Temporada ${this.temporada} · rodada ${this.rodada}`},
        fala:'🤵 “Tem certeza, professor? A porta fica aberta, mas não vou te segurar.”',
        destaque:{rotulo:'O que acontece', titulo:'Você fica livre no mercado', desc:'Recomeça num clube das séries de baixo, no mesmo save. Títulos, acessos e temporadas da carreira continuam contando.', tom:'alerta'},
        kpis:[{rotulo:'Confiança hoje', valor:`${Math.round(this.confianca??this.CONF_INICIAL)}/100`},{rotulo:'Carreira', valor:`${car.titulos} título${car.titulos===1?'':'s'} · ${car.acessos} acesso${car.acessos===1?'':'s'}`}],
      }),
      botoes:[{txt:'Ficar no clube', tipo:'sm'},
        {txt:'Pedir demissão', tipo:'danger', onClick:()=>{
          this.demitido=true; this.ultimato=null;
          this.addExtrato('Treinador pediu demissão', 0);
          this.salvarSupabase(true);
          setTimeout(()=>this.procurarNovoClube(),0); }}]});
  },

  /* ---------- ESTADUAL (pré-temporada) + PREMIAÇÃO POR FASE ---------- */
  criarEstadual(){
    const eu=this.myTeam, me=this.teams[eu]; if(!me) return null;
    const uf=Estadual.ufDe(me), reg=uf&&Estadual.REGIAO[uf];
    const f=i=>this.forcaBaseTime(i), fMe=f(eu);
    const idx=this.teams.map((t,i)=>i).filter(i=>i!==eu);
    const doUF=idx.filter(i=>Estadual.ufDe(this.teams[i])===uf);
    const daReg=idx.filter(i=>!doUF.includes(i) && reg && Estadual.REGIAO[Estadual.ufDe(this.teams[i])]===reg);
    const escolher=(pool,n)=>{ const fortes=[...pool].sort((a,b)=>f(b)-f(a)).slice(0,Math.min(4,n));
      const resto=pool.filter(i=>!fortes.includes(i)).sort((a,b)=>Math.abs(f(a)-fMe)-Math.abs(f(b)-fMe)).slice(0,n-fortes.length);
      return [...fortes,...resto]; };
    let part=escolher(doUF,7);
    if(part.length<7) part=[...part, ...escolher(daReg,7-part.length)];
    if(part.length<7) part=[...part, ...idx.filter(i=>!part.includes(i)).sort((a,b)=>Math.abs(f(a)-fMe)-Math.abs(f(b)-fMe)).slice(0,7-part.length)];
    const seed=[eu,...part].sort((a,b)=>f(b)-f(a));
    const ordem=[0,7,3,4,1,6,2,5].map(k=>seed[k]);
    const confrontos=[]; for(let k=0;k<8;k+=2) confrontos.push([ordem[k],ordem[k+1]]);
    this.estadual={temporada:this.temporada||1, uf, nome:uf?`Campeonato ${Estadual.NOME[uf]}`:'Torneio de Pré-Temporada',
      fase:0, confrontos, historico:[], status:'pendente', campeao:null, ganhos:0, div:me.divisao};
    return this.estadual;
  },
  premioEstadual(chave){ return Math.round((Estadual.BASE[(this.estadual&&this.estadual.div)||this.divisao]||2e5)*Estadual.PREMIO[chave]); },
  premioMaxEstadual(){ return ['participacao','semi','final','titulo'].reduce((a,k)=>a+this.premioEstadual(k),0); },
  pagarEstadual(chave, txt){
    const v=this.premioEstadual(chave), t=this.teams[this.myTeam];
    t.saldo=(t.saldo||0)+v; this.addExtrato(`${this.estadual.nome}: ${txt}`, +v); this.estadual.ganhos+=v; return v;
  },
  // simula UMA fase inteira (jogo único; empate = pênaltis com leve peso da força)
  jogarFaseEstadual(){
    const E=this.estadual; if(!E || E.status==='fim' || E.status==='pulado') return null;
    if(E.status==='pendente'){ E.status='andamento'; this.pagarEstadual('participacao','participação'); }
    const eu=this.myTeam, fz=i=>i===eu?this.forcaDoTime(i):this.forcaBaseTime(i);
    const jogos=E.confrontos.map(([h,a])=>{
      // mesmo modelo das séries simuladas: força³ e (1+M) na fatia do mandante
      const fh=Math.pow(fz(h),Motor.EXP_FORCA)*Math.pow(1+Motor.MANDO_PCT,1), fa=Math.pow(fz(a),Motor.EXP_FORCA), tot=Math.max(1,fh+fa);
      const gh=this.poisson((fh/tot)*2.6), ga=this.poisson((fa/tot)*2.6);
      let venc = gh>ga?h : ga>gh?a : (Math.random()<fh/tot?h:a);
      return {h,a,gh,ga,pen:gh===ga,venc};
    });
    const nomeFase=Estadual.FASES[E.fase];
    E.historico.push({fase:nomeFase, jogos});
    const venc=jogos.map(j=>j.venc), vivo=venc.includes(eu), estava=E.confrontos.some(c=>c.includes(eu));
    const ev={fase:nomeFase, jogos, vivo:vivo&&estava, premio:0, campeao:false};
    if(E.fase===2){
      E.campeao=venc[0]; E.status='fim';
      if(E.campeao===eu){ ev.premio=this.pagarEstadual('titulo','campeão'); ev.campeao=true; Som.tocar('titulo');
        this.torcida=Math.min(100,this.humorTorcida()+8); this.mudarConfianca(4,`Título do ${E.nome}`);
        const car=this.garantirCarreira(); car.estaduais=(car.estaduais||0)+1; }
    } else {
      if(vivo && estava) ev.premio=this.pagarEstadual(E.fase===0?'semi':'final', E.fase===0?'chegou à semifinal':'chegou à final');
      else if(estava) this.torcida=Math.max(0,this.humorTorcida()-3);
      const pares=[]; for(let k=0;k<venc.length;k+=2) pares.push([venc[k],venc[k+1]]);
      E.confrontos=pares; E.fase++;
      if(!E.confrontos.some(c=>c.includes(eu)) && estava && !vivo){ /* eliminado: o resto é simulado quando ele quiser ou ao começar o Brasileiro */ }
    }
    return ev;
  },
  // termina o estadual sem o jogador (ao começar o Brasileiro com ele em andamento)
  resolverEstadualRestante(){
    const E=this.estadual; if(!E) return;
    if(E.status==='pendente'){ E.status='pulado'; return; }
    let n=0; while(E.status==='andamento' && n++<4) this.jogarFaseEstadual();
  },
  abrirEstadualUI(ultimo){
    const E=this.estadual; if(!E) return;
    const eu=this.myTeam, nm=i=>this.esc(this.teams[i].nome), linhaJogo=j=>{
      const meu=j.h===eu||j.a===eu;
      return {a:`${meu?'➤ ':''}${nm(j.h)} ${j.gh}×${j.ga} ${nm(j.a)}`, b:`${j.pen?'pênaltis: ':''}${nm(j.venc)}`}; };
    const eliminado = E.status!=='pendente' && !E.confrontos.some(c=>c.includes(eu)) && E.status!=='fim';
    let destaque, botoes;
    if(E.status==='pendente'){
      destaque={rotulo:'Pré-temporada · opcional', titulo:`${E.nome} · 8 clubes`, desc:`Mata-mata em jogo único. Até ${this.fmtReais(this.premioMaxEstadual())} em prêmios. Não gasta energia nem conta pra artilharia.`};
      botoes=[{txt:'Pular', tipo:'sm', onClick:()=>{ E.status='pulado'; this.renderShell(); this.showTab('escala'); }},
              {txt:`Disputar ▸`, tipo:'primary', onClick:()=>{ const ev=this.jogarFaseEstadual(); this.abrirEstadualUI(ev); this.renderShell(); return true; }}];
    } else if(E.status==='fim'){
      const camp=E.campeao===eu;
      destaque={rotulo:camp?'🏆 Campeão!':'Estadual encerrado', titulo:camp?`Você é campeão do ${E.nome}!`:`Campeão: ${nm(E.campeao)}`, desc:`Prêmios do seu clube: ${this.fmtReais(E.ganhos)}.${camp?' A torcida está em festa.':''}`, tom:camp?'':'alerta'};
      botoes=[{txt:'Fechar', tipo:'primary', onClick:()=>{ this.renderShell(); this.showTab('escala'); }}];
    } else {
      const fase=Estadual.FASES[E.fase];
      destaque = eliminado
        ? {rotulo:'Eliminado', titulo:`Fim da linha no ${E.nome}`, desc:`Prêmios do seu clube: ${this.fmtReais(E.ganhos)}. O estadual segue sem você.`, tom:'alerta'}
        : {rotulo:ultimo&&ultimo.premio?`+${this.fmtReais(ultimo.premio)} de premiação`:'Próxima fase', titulo:`${fase}`, desc:`${E.confrontos.map(c=>`${nm(c[0])} × ${nm(c[1])}`).join(' · ')}`};
      botoes = eliminado
        ? [{txt:'Ver o resto do torneio', tipo:'sm', onClick:()=>{ this.resolverEstadualRestante(); this.abrirEstadualUI(); return true; }},
           {txt:'Fechar', tipo:'primary', onClick:()=>{ this.renderShell(); this.showTab('escala'); }}]
        : [{txt:'Depois', tipo:'sm', onClick:()=>{ this.renderShell(); }},
           {txt:`Jogar ${fase} ▸`, tipo:'primary', onClick:()=>{ const ev=this.jogarFaseEstadual(); this.abrirEstadualUI(ev); this.renderShell(); return true; }}];
    }
    const hist=E.historico.slice(-1)[0];
    this.modalFLK({titulo:`🏆 ${this.esc(E.nome)}`, corpoHTML:this.cartaoDecisao({
        topo:{escudo:this.escudoHTML(this.teams[eu],40), nome:this.esc(this.teams[eu].nome), sub:`Pré-temporada ${E.temporada}${E.uf?` · ${E.uf}`:''}`},
        destaque,
        extraHTML: hist?`<div class="diag-h">${hist.fase}</div><div class="mf-lista">${hist.jogos.map(j=>{ const l=linhaJogo(j); return `<div><b>${l.a}</b><span>${l.b}</span></div>`; }).join('')}</div>`
          : `<div class="diag-h">Quartas de final</div><div class="mf-lista">${E.confrontos.map(c=>`<div><b>${c.includes(eu)?'➤ ':''}${nm(c[0])} × ${nm(c[1])}</b><span></span></div>`).join('')}</div>`,
        kpis:[{rotulo:'Semifinal', valor:'+'+this.fmtReais(this.premioEstadual('semi'))},{rotulo:'Final', valor:'+'+this.fmtReais(this.premioEstadual('final'))},{rotulo:'Título', valor:'+'+this.fmtReais(this.premioEstadual('titulo')), cor:'var(--lemon)'}],
      }), botoes});
  },
  sanearEstadual(e){
    if(!e || !Array.isArray(e.confrontos)) return null;
    const ok=i=>Number.isInteger(+i) && this.teams[+i];
    const conf=e.confrontos.filter(c=>Array.isArray(c)&&c.length===2&&ok(c[0])&&ok(c[1])).map(c=>[+c[0],+c[1]]);
    return {temporada:+e.temporada||1, uf:e.uf||null, nome:String(e.nome||'Estadual').slice(0,40), fase:Math.max(0,Math.min(2,+e.fase||0)), confrontos:conf,
      historico:Array.isArray(e.historico)?e.historico.slice(-3):[], status:['pendente','andamento','fim','pulado'].includes(e.status)?e.status:'pulado',
      campeao:ok(e.campeao)?+e.campeao:null, ganhos:Math.max(0,+e.ganhos||0), div:['A','B','C','D'].includes(e.div)?e.div:'D'};
  },
  // Série D: premiação por fase do mata-mata (classificar + cada fase avançada)
  PREMIO_FASE_D:{classificou:1.5e5, 32:2e5, 16:3e5, 8:4e5, 4:6e5, 2:1e6, 1:2e6},
  premiarFaseMataMata(chave, txt){
    const v=this.PREMIO_FASE_D[chave]; if(!v) return 0;
    const t=this.teams[this.myTeam]; t.saldo=(t.saldo||0)+v; this.addExtrato('Premiação Série D: '+txt, +v); Som.tocar(chave===1?'titulo':'moeda');
    (this._premiosFase||(this._premiosFase=[])).push({txt, v});
    return v;
  },

  /* ====================================================================
     D2 — PARTIDA IMERSIVA: só o MEU jogo ganha estatísticas (posse,
     finalizações, no alvo, escanteios), narração lance a lance com texto
     que depende dos atributos de quem fez (cabeça, de fora, drible,
     arrancada…) e alerta de fadiga dos meus titulares. Nada disso muda o
     resultado: gols continuam vindo do motor; aqui é só a camada de TV.
     ==================================================================== */
  estatMeuJogo(s){
    if(!s.est) s.est={posse:[0,0], fin:[0,0], alvo:[0,0], esc:[0,0], press:0};
    if(!s.narr) s.narr=[];
    return s.est;
  },
  _nomeCurto(n){ const p=String(n||'').trim().split(/\s+/); return p.length>1?p[p.length-1]:p[0]||''; },
  _sorteio(arr){ return arr[Math.floor(Math.random()*arr.length)]; },
  // tipo do gol pelos atributos do autor (e do cruzamento de quem deu o passe)
  tipoDeGol(autor, assist){
    const a=(autor&&autor.ref&&autor.ref.attrs)||{}, b=(assist&&assist.ref&&assist.ref.attrs)||{};
    const v=k=>Math.max(1,+a[k]||50);
    const pesos={
      cabeca: Math.pow(v('heading'),3)*(assist?(1+(+b.crossing||50)/60):0.4),
      fora:   Math.pow(v('long_shots'),3)*0.8,
      drible: Math.pow(v('dribbling'),3)*0.7,
      arrancada: Math.pow((v('pace')+v('acceleration'))/2,3)*0.7,
      finalizacao: Math.pow(v('finishing'),3)*1.2,
    };
    const tot=Object.values(pesos).reduce((x,y)=>x+y,0); let r=Math.random()*tot;
    for(const k in pesos){ r-=pesos[k]; if(r<=0) return k; }
    return 'finalizacao';
  },
  TEXTO_GOL:{
    cabeca:['{a} sobe mais que todo mundo e testa pro fundo da rede!','Cabeçada certeira de {a}!','{a} de cabeça, no cantinho!'],
    fora:['{a} arrisca de fora da área… GOLAÇO!','Bomba de {a} de longe, sem chance pro goleiro!','{a} solta o pé de fora da área e acerta a gaveta!'],
    drible:['{a} passa por dois marcadores e toca na saída do goleiro!','Que jogada de {a}! Driblou e bateu cruzado!','{a} deixa o zagueiro no chão e marca!'],
    arrancada:['{a} dispara em velocidade, ninguém alcança, e marca!','Contra-ataque rápido, {a} sai na cara e não perdoa!','{a} ganha na corrida e empurra pra rede!'],
    finalizacao:['{a} recebe na área e bate firme, gol!','{a} aparece livre e finaliza com categoria!','Oportunista, {a} completa pro gol!'],
  },
  TEXTO_ASSIST:{cabeca:'cruzamento de {b}', fora:'rolada de {b}', drible:'passe de {b}', arrancada:'lançamento de {b}', finalizacao:'passe de {b}'},
  // chamado a cada minuto pro MEU jogo, depois do motor decidir gols e cartões
  lancesMeuJogo(s, fH, fA, n0){
    const L=this.liveState, m=L.min, est=this.estatMeuJogo(s);
    const antes=JSON.stringify([est.posse,est.fin,est.alvo,est.esc]), gols0=[s.gc,s.gf];
    const nome=i=>this.teams[i].nome, lados=[['casa',0,s.h,s.campoH,s.campoA],['fora',1,s.a,s.campoA,s.campoH]];
    const narrar=(txt,tipo,time)=>{ s.narr.push({m,txt,tipo,time}); if(s.narr.length>40) s.narr.shift(); };
    // posse: minuto a minuto, pela força relativa (com ruído)
    const EST={ofensivo:0.04, normal:0, defensivo:-0.04}, eH=EST[(this.cfg[s.h]||{}).estilo]||0, eA=EST[(this.cfg[s.a]||{}).estilo]||0;
    const pH=Math.max(0.28,Math.min(0.72, Math.pow(fH,2.5)/(Math.pow(fH,2.5)+Math.pow(fA,2.5)) + eH - eA + (Math.random()-0.5)*0.3));
    est.posse[Math.random()<pH?0:1]++;
    // eventos do motor neste minuto
    s.evs.slice(n0).forEach(e=>{
      const k=e.time==='casa'?0:1, ti=k?s.a:s.h;
      if(e.tipo==='gol'){
        est.fin[k]++; est.alvo[k]++;
        const campo=k?s.campoA:s.campoH, autor=campo.find(c=>c.nome===e.quem)||{nome:e.quem}, assist=e.assist?campo.find(c=>c.nome===e.assist):null;
        const tipo=this.tipoDeGol(autor,assist); e.estilo=tipo;
        let txt=this._sorteio(this.TEXTO_GOL[tipo]).replace('{a}',this.esc(e.quem||nome(ti)));
        if(e.assist) txt+=` <span class="nr-ast">(${this.TEXTO_ASSIST[tipo].replace('{b}',this.esc(this._nomeCurto(e.assist)))})</span>`;
        narrar(`⚽ GOL DO ${this.esc(nome(ti)).toUpperCase()}! ${txt}`,'gol',e.time);
      } else if(e.tipo==='amarelo') narrar(`🟨 Amarelo pra ${this.esc(e.quem)} (${this.esc(this.teams[ti].abrev||nome(ti))}).`,'cartao',e.time);
      else if(e.tipo==='vermelho') narrar(`🟥 Expulso! ${this.esc(e.quem)} ${e.motivo?'leva o 2º amarelo':'vê o vermelho direto'} e deixa o ${this.esc(nome(ti))} com um a menos.`,'cartao',e.time);
      else if(e.tipo==='sub') narrar(`⇄ Entra ${this.esc(e.quem)} no ${this.esc(nome(ti))}.`,'sub',e.time);
    });
    // finalizações que não viraram gol + escanteios (≈ 12 chutes e 5 escanteios por time/jogo)
    lados.forEach(([time,k,ti,meu,adv])=>{
      const share=k?1-pH:pH;
      if(Math.random()<0.21*share){
        est.fin[k]++;
        const pool=meu.filter(c=>c.posicao!=='GK' && !(c.ref&&c.ref._expulso)); if(!pool.length) return;
        const quem=this._sorteio(pool), a=(quem.ref&&quem.ref.attrs)||{}, gk=adv.find(c=>c.posicao==='GK');
        const deFora=(+a.long_shots||50)>(+a.finishing||50) && Math.random()<0.6;
        if(Math.random()<0.38){ est.alvo[k]++;
          narrar(this._sorteio([`🧤 ${this.esc(this._nomeCurto(quem.nome))} ${deFora?'chuta de fora':'finaliza'}, ${gk?this.esc(this._nomeCurto(gk.nome)):'o goleiro'} defende!`,
            `🧤 Boa defesa de ${gk?this.esc(this._nomeCurto(gk.nome)):'o goleiro'} no chute de ${this.esc(this._nomeCurto(quem.nome))}.`]),'chance',time);
        } else if(Math.random()<0.35) narrar(this._sorteio([`💨 ${this.esc(this._nomeCurto(quem.nome))} ${deFora?'arrisca de longe':'bate'}… pra fora!`,
            `😱 Quase! ${this.esc(this._nomeCurto(quem.nome))} tira tinta da trave.`]),'chance',time);
      }
      if(Math.random()<0.1*share){ est.esc[k]++; if(Math.random()<0.25) narrar(`🚩 Escanteio pro ${this.esc(nome(ti))}.`,'esc',time); }
    });
    if(m===45) narrar('⏸️ Fim do primeiro tempo.','apito');
    if(m===90) narrar('🏁 Fim de jogo!','apito');
    this.atualizarPressao(est, JSON.parse(antes), gols0, [s.gc,s.gf]);
  },
  /* §6.1 item 20 — barra de pressão: índice −100 (fora pressiona) … +100 (casa)
     que decai a cada minuto e sobe com o que aconteceu NESTE minuto: posse,
     finalização, chute no alvo, escanteio, gol. Mostra quem está em cima AGORA,
     não no jogo todo (isso a posse já mostra). Camada de TV: não mexe no motor. */
  PRESS_PESOS:{posse:6, fin:14, alvo:8, esc:8, gol:20}, PRESS_DECAI:0.85, PRESS_LIMIAR:25,   // calibrado: ~70% dos minutos "equilibrado"
  atualizarPressao(est, a, g0, g1){
    const W=this.PRESS_PESOS, d=k=>[0,1].map(i=>({posse:est.posse,fin:est.fin,alvo:est.alvo,esc:est.esc})[k][i]-a[['posse','fin','alvo','esc'].indexOf(k)][i]);
    let v=0;
    ['posse','fin','alvo','esc'].forEach(k=>{ const x=d(k); v+=(x[0]-x[1])*W[k]; });
    v+=((g1[0]-g0[0])-(g1[1]-g0[1]))*W.gol;
    est.press=Math.max(-100, Math.min(100, (est.press||0)*this.PRESS_DECAI + v));
    return est.press;
  },
  pressaoHTML(s, eu){
    const p=(s.est&&s.est.press)||0, lim=this.PRESS_LIMIAR, quem=p>lim?s.h:p<-lim?s.a:null;
    const t=quem!=null?this.teams[quem]:null, meu=quem===this.myTeam;
    const rot=t?`${meu?'🔥':'⚠️'} ${this.esc(t.abrev||t.nome).toUpperCase()} PRESSIONA`:'JOGO EQUILIBRADO';
    const larg=Math.round(Math.abs(p)/2);   // metade da barra = 100
    return `<div class="mj-press ${t?(meu?'meu':'adv'):'eq'}" data-press="${Math.round(p)}" title="Quem está em cima nos últimos minutos">
      <div class="mj-press-bar"><i style="${p>=0?'right:50%':'left:50%'};width:${larg}%"></i><span class="mj-press-meio"></span></div>
      <small>${rot}</small></div>`;
  },
  // painel "Seu jogo" na Arena (atualiza a cada minuto)
  meuJogoHTML(){
    const L=this.liveState, s=this.meuSim(); if(!L||!s) return '';
    const est=this.estatMeuJogo(s), eu=s.h===this.myTeam?0:1;
    const th=this.teams[s.h], ta=this.teams[s.a];
    const totP=Math.max(1,est.posse[0]+est.posse[1]), pos=[Math.round(est.posse[0]/totP*100)]; pos[1]=100-pos[0];
    const barra=(rot,a,b,suf)=>{ const t=Math.max(1,a+b), pa=Math.round(a/t*100);
      return `<div class="mj-est"><b>${a}${suf||''}</b><div class="mj-bar"><i style="width:${pa}%" class="${eu===0?'meu':''}"></i><i style="width:${100-pa}%" class="${eu===1?'meu':''}"></i></div><b>${b}${suf||''}</b><small>${rot}</small></div>`; };
    const campo=eu===0?s.campoH:s.campoA;
    const cans=[...campo].filter(c=>c.ref && !c.ref._expulso && (c.energia??100)<60).sort((x,y)=>x.energia-y.energia).slice(0,4);
    const fad=cans.length?`<div class="mj-fad">🔋 ${cans.map(c=>`<span class="${c.energia<40?'crit':'baixa'}">${this.esc(this._nomeCurto(c.nome))} ${Math.round(c.energia)}%</span>`).join('')}${!L.done&&cans.some(c=>c.energia<40)?`<button class="btn sm" id="mjSub">Trocar</button>`:''}</div>`:'';
    const narr=[...(s.narr||[])].reverse().slice(0,6);
    return `<div class="mj-top">
        <div class="mj-time ${eu===0?'eu':''}">${this.escudoHTML(th,34)}<span>${this.esc(th.nome)}</span></div>
        <div class="mj-placar"><b>${s.gc}</b><span>×</span><b>${s.gf}</b></div>
        <div class="mj-time fora ${eu===1?'eu':''}"><span>${this.esc(ta.nome)}</span>${this.escudoHTML(ta,34)}</div>
      </div>
      ${this.pressaoHTML(s, eu)}
      <div class="mj-grid">
        <div class="mj-ests">${barra('Posse',pos[0],pos[1],'%')}${barra('Finalizações',est.fin[0],est.fin[1])}${barra('No alvo',est.alvo[0],est.alvo[1])}${barra('Escanteios',est.esc[0],est.esc[1])}${fad}</div>
        <div class="mj-narr">${narr.length?narr.map((n,i)=>`<div class="nr nr-${n.tipo} ${n.time?(n.time===(eu===0?'casa':'fora')?'nr-meu':'nr-adv'):''} ${i===0?'novo':''}"><span class="nr-m">${n.m}'</span><span>${n.txt}</span></div>`).join(''):`<div class="nr"><span class="nr-m">0'</span><span>Bola rolando!</span></div>`}</div>
      </div>`;
  },
  atualizarMeuJogo(){
    const box=document.getElementById('meuJogo'); if(!box) return;
    box.innerHTML=this.meuJogoHTML();
    const b=document.getElementById('mjSub'); if(b) b.onclick=()=>this.pausarParaSub();
  },

  /* ---------- COLETIVA PÓS-JOGO (UI) ---------- */
  contextoColetiva(){
    const j=this._ultimoJogo; if(!j) return null;
    const t=this.teams[this.myTeam];
    const onze=new Set(this.onzeDe(this.myTeam).map(p=>p.numero));
    const insat=t.players.filter(p=>!onze.has(p.numero) && Rating.moralDe(p)<40).sort((a,b)=>Rating.moralDe(a)-Rating.moralDe(b))[0];
    const cls=this.classificacao(), idx=cls.findIndex(s=>s.i===this.myTeam);
    const obj=this.garantirObjetivos&&this.garantirObjetivos();
    return {...j, craque:this._craqueRodada||null, insatisfeito:insat?{nome:insat.nome, numero:insat.numero}:null,
      posicao:idx+1, zonaBoa:idx>=0 && idx+1<=Math.max(1,Math.ceil(cls.length*0.3)),
      pressao:(this.confianca??this.CONF_INICIAL)<50, meta:(obj&&obj.principal&&obj.principal.titulo)||'a meta'};
  },
  moralMediaTime(){ const ps=this.teams[this.myTeam].players; return Math.round(ps.reduce((a,p)=>a+Rating.moralDe(p),0)/Math.max(1,ps.length)); },
  aplicarRespostaColetiva(r, alvoNum){
    const t=this.teams[this.myTeam], cl=v=>Math.max(0,Math.min(100,Math.round(v*10)/10));
    if(r.moral) t.players.forEach(p=>{ p.moral=cl(Rating.moralDe(p)+r.moral); });
    if(r.moralAlvo && alvoNum!=null){ const p=t.players.find(x=>x.numero===alvoNum); if(p) p.moral=cl(Rating.moralDe(p)+r.moralAlvo); }
    if(r.cargo) this.mudarConfianca(r.cargo,'Coletiva: '+(r.perfil||'resposta').toLowerCase());
  },
  abrirColetiva(){
    if(!this.garantirOpcoes().coletiva) return;
    const ctx=this.contextoColetiva(); if(!ctx) return;
    const col=Coletiva.montar(ctx); if(!col.perguntas.length) return;
    const t=this.teams[this.myTeam], tot={moral:0, cargo:0, alvo:0};
    const passo=(k)=>{
      const q=col.perguntas[k]; const nomeAlvo=q.alvo!=null?(t.players.find(p=>p.numero===q.alvo)||{}).nome:null;
      const conf=Math.round(this.confianca??this.CONF_INICIAL), mor=this.moralMediaTime();
      const corpo=`<div class="mf">
        <div class="mf-top"><span class="col-mic">🎤</span><div><div class="mf-nome">${this.esc(col.reporter[0])}</div>
          <div class="mf-sub">${this.esc(col.reporter[1])} · ${ctx.meus}×${ctx.deles} vs ${this.esc(ctx.adv)}</div></div></div>
        <div class="mf-kpis n2"><div class="mf-kpi"><small>Moral do time</small><b>${mor}/100</b></div>
          <div class="mf-kpi"><small>Segurança no cargo</small><b>${conf}/100</b></div></div>
        <div class="mf-destaque"><small>Pergunta ${k+1} de ${col.perguntas.length} · ${q.tema}</small><b class="col-q">“${this.esc(q.txt)}”</b></div>
        <div class="col-resps">${q.respostas.map((r,i)=>`<button class="col-resp" data-resp="${i}">
            <small>${r.perfil}</small><span>“${this.esc(r.txt)}”</span>
            <em>${Coletiva.selos(r, nomeAlvo&&nomeAlvo.split(' ')[0]).map(x=>`<i class="${x.neutro?'n':x.bom?'b':'r'}">${x.t}</i>`).join('')}</em></button>`).join('')}</div>
      </div>`;
      return {titulo:'🎤 Coletiva pós-jogo', corpoHTML:corpo,
        botoes:[{txt:'⏩ Pular a coletiva', tipo:'sm'}],
        aoAbrir:(el)=>{ el.querySelectorAll('[data-resp]').forEach(b=>b.onclick=()=>{
          const r=q.respostas[+b.dataset.resp]; this.aplicarRespostaColetiva(r,q.alvo);
          tot.moral+=r.moral||0; tot.cargo+=r.cargo||0; tot.alvo+=r.moralAlvo||0;
          if(k+1<col.perguntas.length) this.modalFLK(passo(k+1));
          else { const m=document.getElementById('flkModal'); if(m) m.remove(); this.fimColetiva(tot); this._proximoDaFila(); }
        }); }};
    };
    this.modalFLK({...passo(0), fila:true});
  },
  fimColetiva(tot){
    const f=v=>(v>0?'+':'')+v;
    this.renderShell(); if(!this.liveState) this.showTab('escala');
    Tutorial.toast(`🎤 Coletiva encerrada · moral <b>${f(tot.moral)}</b> · cargo <b>${f(tot.cargo)}</b>`);
  },

  // propostas que chegaram nesta rodada viram modais de decisão (em fila)
  avisarPropostasNovas(){
    (this.ofertasRecebidas||[]).filter(o=>!o.avisada).forEach(o=>{ o.avisada=true; this.decidirVendaUI(o.pid,{fila:true, nova:true}); });
  },
  /* §6.1 item 7 — impacto da venda ANTES de aceitar: folha depois, força do
     setor e do time (melhor escalação possível na formação atual, com e sem o
     jogador) e o provável substituto (quem entra no onze ideal no lugar dele).
     Só leitura: não mexe na escalação. */
  impactoVenda(pid){
    const i=this.myTeam, t=this.teams[i], c=this.cfg[i]; if(!t||!c) return null;
    const p=t.players.find(x=>x.pid===pid); if(!p) return null;
    const slots=[]; (LINHAS_FM[c.formacao]||[]).forEach(l=>l.forEach(pos=>slots.push(pos)));
    const disp=t.players.filter(x=>!this.indisponivel(x));
    const antes=Escalacao.atribuir(disp, slots);
    const depois=Escalacao.atribuir(disp.filter(x=>x.pid!==pid), slots);
    const posAtual=this.posDe(i,p.numero);
    const noOnzeIdeal=antes.find(a=>a.p===p);
    const setor=POS_SETOR[(posAtual!=='BANCO'&&posAtual!=='FORA')?posAtual:(noOnzeIdeal?noOnzeIdeal.pos:Escalacao.posNatural(p))]||'MEI';
    // força na vaga = a mesma nota que a escalação automática maximiza (overall na
    // posição − penalidade de improviso), então vender nunca "melhora" o time
    const media=(atr,filtro)=>{ const v=atr.filter(a=>filtro(a.pos)).map(a=>a.p?Escalacao.nota(a.p,a.pos,Escalacao.posNatural(a.p)):0);
      return v.length?Math.round(v.reduce((s,x)=>s+x,0)/v.length*10)/10:0; };
    const doSetor=pos=>POS_SETOR[pos]===setor;
    const idsAntes=new Set(antes.filter(a=>a.p).map(a=>a.p.pid));
    const entra=depois.find(a=>a.p && !idsAntes.has(a.p.pid));
    const vagaVazia=depois.some(a=>!a.p) && !antes.some(a=>!a.p);
    return { setor, nomeSetor:{GK:'Goleiro',DEF:'Defesa',MEI:'Meio',ATQ:'Ataque'}[setor]||setor,
      noOnzeIdeal:!!noOnzeIdeal,
      setorAntes:media(antes,doSetor), setorDepois:media(depois,doSetor),
      timeAntes:media(antes,()=>true), timeDepois:media(depois,()=>true),
      substituto: entra ? {nome:entra.p.nome, pos:entra.pos, ov:Motor.overallEm(entra.p,entra.pos),
        natural:Escalacao.posNatural(entra.p)===entra.pos,
        mesmoSetor:POS_SETOR[Escalacao.posNatural(entra.p)]===POS_SETOR[entra.pos]} : null,
      vagaVazia,
      folhaAntes:this.folhaDe(i), folhaDepois:this.folhaDe(i)-Math.round((p.salario||0)*1000) };
  },
  // bloco "Impacto no time" pros modais de venda e leilão (padrão §6.3)
  impactoVendaHTML(pid){
    const m=this.impactoVenda(pid); if(!m) return '';
    const f1=v=>v.toFixed(1).replace('.',',');
    const dif=(a,b)=>{ const d=Math.round((b-a)*10)/10; return d===0?'<span style="color:var(--gray)">=</span>':`<span style="color:${d<0?'var(--loss)':'var(--lemon)'}">${d>0?'+':'−'}${f1(Math.abs(d))}</span>`; };
    const sub = m.vagaVazia ? '<span style="color:var(--loss)">ninguém — sobra vaga</span>'
      : !m.noOnzeIdeal ? '<span style="color:var(--gray)">não muda o onze</span>'
      : m.substituto ? `${this.esc(m.substituto.nome)} <small style="color:var(--gray);font-family:'Space Mono'">${m.substituto.pos}${m.substituto.natural?'':m.substituto.mesmoSetor?' · adaptado':' · improvisado'} · ${m.substituto.ov}</small>`
      : '<span style="color:var(--gray)">rearranjo do onze</span>';
    return `<div class="mf-impacto" data-impacto="${pid}"><small style="display:block;font-size:10px;color:var(--gray);text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px">Impacto no time (melhor escalação na formação atual)</small>
      <div class="mf-kpis n4">
        <div class="mf-kpi"><small>Força · ${m.nomeSetor}</small><b data-k="setor">${f1(m.setorAntes)} → ${f1(m.setorDepois)} ${dif(m.setorAntes,m.setorDepois)}</b></div>
        <div class="mf-kpi"><small>Força do time</small><b data-k="time">${f1(m.timeAntes)} → ${f1(m.timeDepois)} ${dif(m.timeAntes,m.timeDepois)}</b></div>
        <div class="mf-kpi"><small>Folha depois</small><b data-k="folha">${this.fmtReais(m.folhaDepois)}<small style="color:var(--gray);font-family:'Space Mono'"> /mês</small></b></div>
        <div class="mf-kpi"><small>Provável substituto</small><b data-k="sub" style="font-size:12px">${sub}</b></div>
      </div></div>`;
  },
  // modal de decisão de venda: quem quer, quanto, impacto no caixa/folha/escalação
  decidirVendaUI(pid, op){
    op=op||{};
    const o=(this.ofertasRecebidas||[]).find(x=>x.pid===pid); if(!o) return;
    const t=this.teams[this.myTeam], p=t.players.find(x=>x.pid===pid); if(!p) return;
    const comprador=this.teams[o.de];
    const vm=this.valorMercadoReais(p), caixa=t.saldo||0;
    const pos=this.posDe(this.myTeam,p.numero), titular=pos!=='BANCO'&&pos!=='FORA';
    const mg=Motor.melhorGeral(p);
    const pct=vm>0?Math.round(o.valor/vm*100):100;
    const fim=()=>{ this.salvarSupabase(true); this.renderShell(); if(!op.fila) this.showTab('mercado'); };
    this.modalFLK({fila:!!op.fila, titulo:op.nova?'📨 Proposta recebida':'Vender jogador?',
      corpoHTML:this.cartaoDecisao({
        topo:{escudo:this.escudoHTML(comprador,40), nome:this.esc(o.deNome), sub:`quer contratar · Série ${comprador.divisao}`},
        destaque:{rotulo:titular?'Titular do seu time':'Jogador à venda', titulo:this.esc(p.nome),
          desc:`${mg.pos} · força ${p.forca} · ${p.idade||'–'} anos · salário ${this.fmtm(p.salario)}/mês`},
        kpis:[
          {rotulo:'Oferta', valor:this.fmtReais(o.valor), cor:pct>=100?'var(--lemon)':pct>=90?'#e8c547':'var(--loss)'},
          {rotulo:'Valor de mercado', valor:this.fmtReais(vm)},
          {rotulo:'Caixa depois', valor:this.fmtReais(caixa+o.valor), cor:'var(--lemon)'},
          {rotulo:'Oferta × valor', valor:pct+'%'},
        ],
        aviso:titular?`⚠️ ${this.esc(p.nome.split(' ')[0])} é titular e sai da escalação se você vender.`:'',
        extraHTML:this.impactoVendaHTML(pid),
      }),
      botoes:[
        {txt:'Recusar', tipo:'sm', onClick:()=>{ this.responderOferta(pid,false); fim(); }},
        ...(op.fila?[{txt:'Decidir depois', tipo:'sm'}]:[]),
        {txt:'Aceitar venda', tipo:'primary', onClick:()=>{
          const r=this.responderOferta(pid,true); fim();
          this.avisoFLK(r.ok?'✅ Venda concluída':'❌ Não deu', r.msg, r.ok?'var(--lemon)':'var(--loss)');
        }},
      ]});
  },

  /* ---------- ESTATÍSTICAS DA TEMPORADA (A2) ----------
     Agrega jogadores da MINHA divisão a partir de dados que já existem
     (golsTemp do motor, notas do A1). Tudo re-derivável — nada persistido novo. */

  // todos os jogadores da minha divisão, com o time anexado, para rankings
  _jogadoresDaMinhaDivisao(){
    const div=this.divisao;
    const out=[];
    this.indicesDaDivisao(div).forEach(ti=>{
      const t=this.teams[ti]; if(!t) return;
      t.players.forEach(p=>out.push({p, ti, timeNome:t.nome, timeAbrev:t.abrev}));
    });
    return out;
  },
  // top artilheiros da temporada (gols > 0), maior primeiro
  topArtilheiros(n=10){
    return this._jogadoresDaMinhaDivisao()
      .filter(o=>(o.p.golsTemp||0)>0)
      .sort((a,b)=>(b.p.golsTemp||0)-(a.p.golsTemp||0) || (b.p._somaNotas||0)-(a.p._somaNotas||0))
      .slice(0,n);
  },
  // líderes de assistência da temporada (assistTemp > 0)
  topAssistencias(n=10){
    return this._jogadoresDaMinhaDivisao()
      .filter(o=>(o.p.assistTemp||0)>0)
      .sort((a,b)=>(b.p.assistTemp||0)-(a.p.assistTemp||0) || (b.p.golsTemp||0)-(a.p.golsTemp||0))
      .slice(0,n);
  },
  // melhores notas médias da temporada (mínimo de jogos pra evitar amostra pequena)
  topNotas(n=10, minJogos=3){
    return this._jogadoresDaMinhaDivisao()
      .filter(o=>(o.p._qtdNotas||0)>=minJogos)
      .map(o=>({...o, media:o.p._somaNotas/o.p._qtdNotas}))
      .sort((a,b)=>b.media-a.media)
      .slice(0,n);
  },
  // craque da última rodada do MEU time (setado no encerrarRodada)
  craqueDaRodada(){ return this._craqueRodada||null; },

  // A2: sparkline SVG de uma série numérica (sem libs). vals = array de números.
  sparkline(vals, cor){
    const n=vals.length;
    if(n<2) return '<div style="color:var(--muted);font-size:.85em;padding:8px 0">Um gráfico aparece a partir da 2ª temporada.</div>';
    const W=260,H=54,pad=4;
    const min=Math.min(...vals), max=Math.max(...vals), amp=(max-min)||1;
    const x=i=>pad+i*(W-2*pad)/(n-1);
    const y=v=>H-pad-((v-min)/amp)*(H-2*pad);
    const pts=vals.map((v,i)=>`${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const c=cor||'var(--lemon)';
    return `<svg viewBox="0 0 ${W} ${H}" width="100%" height="${H}" preserveAspectRatio="none" style="display:block">
      <polyline points="${pts}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <circle cx="${x(n-1).toFixed(1)}" cy="${y(vals[n-1]).toFixed(1)}" r="3" fill="${c}"/>
    </svg>`;
  },

  /* ---------- OBJETIVOS (A3) ---------- */
  garantirObjetivos(){
    if(!this.objetivos || this.objetivos.div!==this.divisao){
      this.objetivos=Objetivos.novaTemporada(this.divisao);
    }
    return this.objetivos;
  },
  registrarEventosObjetivos(ev){
    const o=this.garantirObjetivos();
    o.sec.forEach(s=>{
      if(s.feito) return;
      let inc=0;
      switch(s.ev){
        case 'vitCasa': if(ev.resultado==='v' && ev.souCasa) inc=1; break;
        case 'vitoria': if(ev.resultado==='v') inc=1; break;
        case 'gols':    inc=ev.meusGols||0; break;
        case 'clean':   if(ev.golsAdv===0) inc=1; break;
        case 'invicto': if(ev.resultado==='d'){ s.prog=0; } else { s.prog=(s.prog||0)+1; }
          if(s.prog>=s.meta) this.concluirObjetivoSec(s);
          return;
      }
      if(inc>0){ s.prog=Math.min(s.meta,(s.prog||0)+inc); if(s.prog>=s.meta) this.concluirObjetivoSec(s); }
    });
  },
  concluirObjetivoSec(s){
    if(s.feito) return;
    s.feito=true; s.prog=s.meta;
    const t=this.teams[this.myTeam]; if(t){ t.saldo=(t.saldo||0)+s.premioBase; this.addExtrato('Objetivo: '+s.titulo, +s.premioBase); }
    if(!Array.isArray(this._objetivosConcluidos)) this._objetivosConcluidos=[];
    this._objetivosConcluidos.push({id:s.id, titulo:s.titulo, premio:s.premioBase});
  },
  // gancho de AD (Bloco B): dobra o prêmio de um objetivo já concluído, uma vez
  /* ---------- ANÚNCIOS RECOMPENSADOS (Bloco B) ----------
     mostrarAnuncio é o ÚNICO ponto de integração de ad do jogo.
     - Quem removeu anúncios (adFree) NUNCA vê ad — recebe a recompensa direto.
     - WEB (AdSense H5 Games Ads, módulo Ads): se há anúncio recompensado pronto,
       o modal oferece "Assistir e receber"; onRecompensa só roda se o anúncio for
       visto até o fim (adViewed); fechou antes (adDismissed) → onCancelar.
     - Sem anúncio disponível (programa H5 ainda não aprovado, bloqueador, sem
       estoque): regra da versão web (§5) — o bônus sai sem anúncio ("Receber bônus").
     - APP (AdMob, Bloco E): entra aqui também, escolhido pela superfície. */
  mostrarAnuncio({titulo, descricao, onRecompensa, onCancelar}){
    if(this.semAnuncios()){ onRecompensa&&onRecompensa(); return; }  // comprou: sem ad, recompensa direta
    if(!this.modalFLK){ onRecompensa&&onRecompensa(); return; }
    const abrir=(ad)=>this.modalFLK({ titulo:titulo||'🎁 Bônus',
      corpoHTML:`<p style="line-height:1.6">${descricao||'Receba uma recompensa extra.'}</p>
        <p style="color:var(--muted);font-size:.85em">${ad?'Assista a um anúncio curto até o fim para receber. É opcional — nunca obrigatório.':'Bônus por conta da casa.'}</p>`,
      botoes:[
        ad ? {txt:'▶ Assistir e receber', tipo:'primary', onClick:()=>{ this._verAnuncio(ad,{onRecompensa,onCancelar}); return false; }}
           : {txt:'🎁 Receber bônus', tipo:'primary', onClick:()=>{ onRecompensa&&onRecompensa(); return false; }},
        {txt:'Agora não', tipo:'sm', onClick:()=>{ onCancelar&&onCancelar(); return false; }}
      ] });
    if(!Ads.ativo()) return abrir(null);          // síncrono: sem SDK, sem espera
    Ads.prepararRecompensa('bonus').then(ad=>abrir(ad)).catch(()=>abrir(null));
  },
  _verAnuncio(ad,{onRecompensa,onCancelar}){
    let pago=false;
    ad.mostrar({   // pausa o áudio do jogo durante o anúncio (sem mexer nas configurações salvas)
      antes:()=>{ try{ Som.ctx&&Som.ctx.suspend(); }catch(e){} },
      depois:()=>{ try{ Som.ctx&&Som.ctx.resume(); }catch(e){} },
      viewed:()=>{ if(pago) return; pago=true; onRecompensa&&onRecompensa(); },
      dismissed:()=>{ if(pago) return; onCancelar&&onCancelar();
        this.avisoFLK&&this.avisoFLK('Anúncio fechado antes do fim','Sem bônus desta vez — dá pra tentar de novo quando quiser.','var(--muted)'); }
    });
  },
  resgatarBonusAd(secId){
    const o=this.garantirObjetivos(); const s=o.sec.find(x=>x.id===secId);
    if(!s || !s.feito || s.adUsado) return false;
    s.adUsado=true;
    const t=this.teams[this.myTeam]; if(t){ t.saldo=(t.saldo||0)+s.premioBase; this.addExtrato('Bônus 2x'+(this.semAnuncios()?'':' (anúncio)')+': '+s.titulo, +s.premioBase); }
    return true;
  },
  // dobra o prêmio de um objetivo concluído: via ad (grátis) ou direto (adFree).
  assistirAnuncioBonus(secId){
    const o=this.garantirObjetivos(); const s=o.sec.find(x=>x.id===secId);
    if(!s || !s.feito || s.adUsado) return;
    this.mostrarAnuncio({
      titulo:'▶ Dobrar prêmio',
      descricao:`Dobre o prêmio de "${this.esc(s.titulo)}" — mais <b>${this.fmtM(s.premioBase/1e6)}</b> no seu caixa.`,
      onRecompensa:()=>{ if(this.resgatarBonusAd(secId)){
        this.salvarSupabase&&this.salvarSupabase(true); this.renderCompeticoes(); this.renderFinancas&&this.renderFinancas();
        this.avisoFLK&&this.avisoFLK('🎁 Bônus em dobro!', `Prêmio de "${s.titulo}" dobrado: +${this.fmtM(s.premioBase/1e6)}.`, 'var(--lemon)'); } }
    });
  },
  /* ---------- B1: bônus recompensados extras (05/10/2026) ----------
     Opt-in, sempre fora da partida, passam pelo mostrarAnuncio() (quem tem
     remove-ads recebe direto; na versão web saem sem anúncio — §5):
       ⚡ Fisioterapia extra: +10 de energia pro elenco, 1x por rodada;
       🔭 Relatório do olheiro: revela uma FAIXA de 5 pontos do potencial oculto
          de qualquer jogador (meu ou não), 3 por rodada; o que foi revelado fica
          salvo. A faixa contém o potencial real mas não é centrada nele. */
  BONUS_ENERGIA:10, OLHEIRO_POR_RODADA:3, OLHEIRO_MAX_SALVOS:400,
  chaveRodada(){ return (this.temporada||1)+'-'+(this.rodada||0); },
  garantirBonus(){
    if(!this.bonus || typeof this.bonus!=='object') this.bonus={energia:null, olheiroRod:null, olheiroUsos:0, revelados:{}};
    if(!this.bonus.revelados || typeof this.bonus.revelados!=='object') this.bonus.revelados={};
    return this.bonus;
  },
  sanearBonus(v){
    const b={energia:null, olheiroRod:null, olheiroUsos:0, revelados:{}};
    if(!v || typeof v!=='object') return b;
    const chave=x=>typeof x==='string' && /^\d{1,5}-\d{1,4}$/.test(x) ? x : null;
    b.energia=chave(v.energia); b.olheiroRod=chave(v.olheiroRod);
    b.olheiroUsos=Math.max(0,Math.min(this.OLHEIRO_POR_RODADA, +v.olheiroUsos||0));
    const rv=(v.revelados && typeof v.revelados==='object') ? v.revelados : {};
    Object.keys(rv).slice(-this.OLHEIRO_MAX_SALVOS).forEach(pid=>{ const f=rv[pid];
      if(isFinite(+pid) && f && isFinite(+f.lo) && isFinite(+f.hi)) b.revelados[pid]={lo:Math.round(+f.lo), hi:Math.round(+f.hi)}; });
    return b;
  },
  partidaRolando(){ return !!(this.liveState && !this.liveState.done); },
  podeBonusEnergia(){
    return !this.partidaRolando() && !this.tempEncerrada && this.garantirBonus().energia!==this.chaveRodada();
  },
  aplicarBonusEnergia(){
    if(!this.podeBonusEnergia()) return 0;
    const t=this.teams[this.myTeam]; if(!t) return 0;
    let n=0; t.players.forEach(p=>{ const e=p.energia||0; p.energia=Math.min(100, e+this.BONUS_ENERGIA); if(p.energia>e) n++; });
    this.garantirBonus().energia=this.chaveRodada();
    return n;
  },
  bonusEnergiaUI(){
    if(!this.podeBonusEnergia()) return;
    this.mostrarAnuncio({ titulo:'⚡ Fisioterapia extra',
      descricao:`+${this.BONUS_ENERGIA} de energia pra todo o elenco antes do próximo jogo. Uma vez por rodada.`,
      onRecompensa:()=>{ const n=this.aplicarBonusEnergia(); this.salvarSupabase&&this.salvarSupabase(true);
        this.renderShell(); this.showTab('escala');
        this.avisoFLK&&this.avisoFLK('⚡ Elenco recuperado', n?`${n} jogador${n===1?'':'es'} ganharam +${this.BONUS_ENERGIA} de energia.`:'O elenco já estava com energia cheia.', 'var(--lemon)'); } });
  },
  olheiroRestante(){
    const b=this.garantirBonus();
    return b.olheiroRod!==this.chaveRodada() ? this.OLHEIRO_POR_RODADA : Math.max(0, this.OLHEIRO_POR_RODADA-(b.olheiroUsos||0));
  },
  faixaPotencial(p){
    const pot=Math.round(p.potential || Motor.melhorGeral(p).ov);
    const off=(Math.abs(p.pid||0)%4)+1;          // 1..4: a faixa de 5 contém o real, sem ser centrada
    return {lo:pot-off, hi:pot-off+4};
  },
  reveladoDe(p){ return (p && this.garantirBonus().revelados[p.pid]) || null; },
  revelarPotencial(p){
    if(!p) return null;
    const ja=this.reveladoDe(p); if(ja) return ja;
    if(this.olheiroRestante()<=0) return null;
    const b=this.garantirBonus();
    if(b.olheiroRod!==this.chaveRodada()){ b.olheiroRod=this.chaveRodada(); b.olheiroUsos=0; }
    b.olheiroUsos++;
    const f=this.faixaPotencial(p); b.revelados[p.pid]=f;
    const ks=Object.keys(b.revelados); if(ks.length>this.OLHEIRO_MAX_SALVOS) delete b.revelados[ks[0]];
    return f;
  },
  olheiroHTML(sel){
    const f=this.reveladoDe(sel), ov=Motor.melhorGeral(sel).ov;
    if(f){
      const falta=f.lo-ov;
      const leitura = f.hi<=ov ? 'já chegou no auge' : falta>=8 ? 'muito a crescer' : falta>=3 ? 'ainda cresce' : 'perto do teto';
      return `<div class="ficha-olheiro"><span>🔭 Potencial (olheiro)</span><b>${f.lo}–${f.hi}</b> <small>hoje ${ov} · ${leitura}</small></div>`;
    }
    const rest=this.olheiroRestante();
    return `<div class="ficha-olheiro"><button class="btn sm" id="fmOlheiro" ${rest<=0?'disabled':''}>🔭 Relatório do olheiro</button>
      <small>${rest>0?`revela a faixa de potencial · ${rest} nesta rodada`:'o olheiro volta na próxima rodada'}</small></div>`;
  },
  olheiroUI(i, num){
    const p=this.teams[i]&&this.teams[i].players.find(x=>x.numero===num); if(!p || this.olheiroRestante()<=0) return;
    // a ficha fica por cima dos modais FLK: fecha e reabre depois (com o resultado)
    const tinhaFicha=!!document.getElementById('fichaModal'); document.getElementById('fichaModal')?.remove();
    const reabrir=()=>{ if(tinhaFicha) this.abrirFichaModal(i,num); };
    this.mostrarAnuncio({ titulo:'🔭 Relatório do olheiro',
      descricao:`O olheiro estima até onde <b>${this.esc(p.nome)}</b> pode chegar (faixa de potencial). ${this.olheiroRestante()} relatório${this.olheiroRestante()===1?'':'s'} nesta rodada.`,
      onRecompensa:()=>{ if(this.revelarPotencial(p)){ this.salvarSupabase&&this.salvarSupabase(true); } reabrir(); },
      onCancelar:reabrir });
  },
  avaliarPrincipal(destino){
    const o=this.garantirObjetivos(); const P=o.principal; if(!P || o.principalStatus!=='aberto') return null;
    const eu=this.myTeam;
    const subi = destino && destino.sobem && destino.sobem.includes(eu);
    const cai  = destino && destino.caem  && destino.caem.includes(eu);
    let ok=false;
    if(P.id==='ficar_a')       ok = !cai;
    else if(P.id==='subir_d')  ok = subi;
    else                       ok = subi;
    o.principalStatus = ok?'cumprido':'falhou';
    this.mudarConfianca(ok?P.confOk:P.confFail, ok?'Meta da diretoria cumprida':'Meta da diretoria não cumprida');
    if(ok){ const t=this.teams[eu]; if(t){ t.saldo=(t.saldo||0)+P.premio; this.addExtrato('Meta da diretoria: '+P.titulo, +P.premio); } }
    return {ok, premio:ok?P.premio:0, titulo:P.titulo};
  },

  // A2: retrato do meu clube nesta temporada (pra série histórica)
  retratoClube(){
    const t=this.teams[this.myTeam]; if(!t) return null;
    const jog=t.players||[];
    const ovs=jog.map(p=>Rating.overallGlobal(p)).filter(v=>v>0);
    const ovMedio = ovs.length ? Math.round(ovs.reduce((a,b)=>a+b,0)/ovs.length) : 0;
    const valorElenco = jog.reduce((a,p)=>a+(this.valorDe?this.valorDe(p):0),0);
    return { temporada:this.temporada||1, divisao:this.divisao,
             saldo:Math.round(t.saldo||0), valorElenco:Math.round(valorElenco), ovMedio };
  },
  // registra o retrato no histórico (idempotente por temporada)
  registrarHistoricoClube(){
    const r=this.retratoClube(); if(!r) return;
    if(!Array.isArray(this.histClube)) this.histClube=[];
    if(this.histClube.some(h=>h.temporada===r.temporada)) return; // já registrado
    this.histClube.push(r);
    if(this.histClube.length>50) this.histClube=this.histClube.slice(-50); // teto
  },

  renderCompeticoes(){
    const el=document.getElementById('tab-competicoes');
    if(!el) return;
    if(!this.teams.length){ el.innerHTML=this.vazioHTML(); return; }
    const aba=this.cmpAba||(this.grupos?'grupos':'liga');
    const nomeDiv=({A:'Série A',B:'Série B',C:'Série C',D:'Série D'})[this.divisao]||'Liga';
    const outras=Object.keys(this.ligas||{}).filter(d=>d!==this.divisao).sort();
    // marca o meu time em verde-limão (classe "eu") + flag "SEU TIME"
    const flag=ti=>ti===this.myTeam?' <span class="cmp-euflag">SEU TIME</span>':'';
    el.innerHTML=`
      <div class="cmp-tabs">
        ${this.grupos?`<button class="cmp-tab ${aba==='grupos'?'on':''}" data-cmp="grupos">${nomeDiv} · Grupos</button>`:''}
        ${(this.mataMata||this.fase==='ko'||this.fase==='fim')?`<button class="cmp-tab ${aba==='ko'?'on':''}" data-cmp="ko">Mata-mata</button>`:''}
        ${!this.grupos?`<button class="cmp-tab ${aba==='liga'?'on':''}" data-cmp="liga">${nomeDiv}</button>`:''}
        ${outras.map(d=>`<button class="cmp-tab ${aba===d?'on':''}" data-cmp="${d}">Série ${d}</button>`).join('')}
        <button class="cmp-tab ${aba==='stats'?'on':''}" data-cmp="stats">📊 Estatísticas</button>
      </div>
      <div id="cmpBody"><div class="cmp-nota">Carregando...</div></div>`;
    el.querySelectorAll('[data-cmp]').forEach(b=>b.onclick=()=>{ this.cmpAba=b.dataset.cmp; this.renderCompeticoes(); });
    const body=document.getElementById('cmpBody');

    if(aba==='grupos' && this.grupos){
      const meu=this.indiceDoGrupo(this.myTeam);
      body.innerHTML=`
        <div class="cmp-nota">Os ${Competicao.formatoDe('D').avancamPorGrupo} melhores de cada grupo avançam ao mata-mata. Seu grupo está destacado.</div>
        <div class="cmp-grid">
        ${this.grupos.map((g,gi)=>{
          const cls=Competicao.classificarGrupo(this.stats,g,i=>this.teams[i].nome);
          return `<div class="cmp-grupo ${gi===meu?'meu':''}">
            <div class="cmp-grupo-h">Grupo ${gi+1} ${gi===meu?'<span class="cmp-badge">SEU GRUPO</span>':''}</div>
            ${cls.map((s,pos)=>`<div class="cmp-row ${pos<Competicao.formatoDe('D').avancamPorGrupo?'classifica':''} ${s.i===this.myTeam?'eu':''}">
              <span class="cmp-pos">${pos+1}º</span>
              <span class="cmp-nome">${this.teams[s.i].nome}${flag(s.i)}</span>
              <span class="cmp-j">${s.j}j</span>
              <span class="cmp-pts">${s.pts}</span>
            </div>`).join('')}
          </div>`;
        }).join('')}</div>`;
      return;
    }
    if(aba==='ko'){
      const mm=this.mataMata, hist=(mm&&mm.historico)||[];
      const nome=ti=>this.teams[ti]?this.teams[ti].nome+flag(ti):'—';
      body.innerHTML=`
        <div class="cmp-nota">Confrontos de ida e volta. Os 4 semifinalistas sobem à Série C; mais 2 vagas saem da repescagem entre os eliminados nas quartas.</div>
        <div class="cmp-ko">
          ${hist.map(f=>`<div class="cmp-ko-fase">
            <div class="cmp-ko-h">${f.fase}</div>
            ${f.confrontos.map((cf,k)=>`<div class="cmp-ko-cf ${cf.includes(this.myTeam)?'eu':''}">
              ${f.vencedores[k]===cf[0]?`<b>${nome(cf[0])}</b>`:nome(cf[0])} ×
              ${f.vencedores[k]===cf[1]?`<b>${nome(cf[1])}</b>`:nome(cf[1])}
            </div>`).join('')}
          </div>`).join('')}
          ${mm&&mm.confrontos&&this.fase==='ko'?`<div class="cmp-ko-fase" style="border-color:var(--lemon)">
            <div class="cmp-ko-h">${mm.faseNome} · em disputa</div>
            ${mm.confrontos.map(cf=>`<div class="cmp-ko-cf ${cf.includes(this.myTeam)?'eu':''}">${nome(cf[0])} × ${nome(cf[1])}</div>`).join('')}
          </div>`:''}
          ${mm&&mm.campeao!=null?`<div class="cmp-ko-fase" style="border-color:var(--lemon)">
            <div class="cmp-ko-h">🏆 Campeão</div>
            <div class="cmp-ko-cf ${mm.campeao===this.myTeam?'eu':''}"><b>${nome(mm.campeao)}</b></div>
          </div>`:''}
        </div>
        ${!hist.length&&!(mm&&mm.confrontos)?'<div class="cmp-nota">O mata-mata começa depois da fase de grupos.</div>':''}`;
      return;
    }
    if(aba==='liga'){
      const ordem=this.classificacao();
      body.innerHTML=`<div class="cmp-grid"><div class="cmp-grupo meu">
        <div class="cmp-grupo-h">${nomeDiv}</div>
        ${ordem.map((s,pos)=>`<div class="cmp-row ${s.i===this.myTeam?'eu':''}">
          <span class="cmp-pos">${pos+1}º</span><span class="cmp-nome">${this.teams[s.i].nome}${flag(s.i)}</span>
          <span class="cmp-j">${s.j}j</span><span class="cmp-pts">${s.pts}</span></div>`).join('')}
      </div></div>`;
      return;
    }
    if(aba==='stats'){
      const arts=this.topArtilheiros(10);
      const notas=this.topNotas(10,3);
      const craque=this.craqueDaRodada();
      // A3: painel de objetivos da temporada
      const obj=this.garantirObjetivos();
      const P=obj.principal;
      const barraObj=(prog,meta)=>{ const pct=Math.min(100,Math.round((prog/meta)*100));
        return `<div class="obj-bar"><div class="obj-bar-fill" style="width:${pct}%"></div></div>`; };
      const secHTML=obj.sec.map(s=>`
        <div class="obj-card ${s.feito?'obj-done':''}">
          <div class="obj-card-h">${s.feito?'✅':'🎯'} ${this.esc(s.titulo)}</div>
          <div class="obj-desc">${this.esc(s.desc)}</div>
          ${barraObj(s.prog,s.meta)}
          <div class="obj-foot">
            <span class="obj-prog">${Math.min(s.prog,s.meta)}/${s.meta}</span>
            ${s.feito
              ? (s.adUsado
                  ? `<span class="obj-premio">+${this.fmtM(s.premioBase/1e6)} <span style="color:var(--muted)">(2x resgatado)</span></span>`
                  : `<button class="btn sm obj-ad" data-objad="${s.id}">${this.semAnuncios()?'':'▶ '}Dobrar (+${this.fmtM(s.premioBase/1e6)})${this.semAnuncios()?'':' c/ anúncio'}</button>`)
              : `<span class="obj-premio">Prêmio ${this.fmtM(s.premioBase/1e6)}</span>`}
          </div>
        </div>`).join('');
      const principalHTML=`
        <div class="obj-card obj-principal">
          <div class="obj-card-h">🏛️ Meta da diretoria — ${this.esc(P.titulo)}</div>
          <div class="obj-desc">${this.esc(P.desc)}</div>
          <div class="obj-foot"><span class="obj-premio">Prêmio ${this.fmtM(P.premio/1e6)} + confiança</span>
            <span class="obj-prog">${obj.principalStatus==='aberto'?'Em andamento':(obj.principalStatus==='cumprido'?'✅ Cumprida':'❌ Falhou')}</span></div>
        </div>`;
      // A2: série histórica + temporada corrente (ao vivo)
      const serie=[...(this.histClube||[])];
      const atual=this.retratoClube();
      if(atual && !serie.some(h=>h.temporada===atual.temporada)) serie.push(atual);
      const linhaArt=(o,pos)=>`<div class="cmp-row ${o.ti===this.myTeam?'eu':''}">
        <span class="cmp-pos">${pos+1}º</span>
        <span class="cmp-nome">${this.esc(o.p.nome)} <span style="color:var(--muted);font-size:.85em">${o.timeAbrev||''}</span>${flag(o.ti)}</span>
        <span class="cmp-pts">${o.p.golsTemp||0}</span>
      </div>`;
      const asts=this.topAssistencias(10);
      const linhaAst=(o,pos)=>`<div class="cmp-row ${o.ti===this.myTeam?'eu':''}">
        <span class="cmp-pos">${pos+1}º</span>
        <span class="cmp-nome">${this.esc(o.p.nome)} <span style="color:var(--muted);font-size:.85em">${o.timeAbrev||''}</span>${flag(o.ti)}</span>
        <span class="cmp-pts">${o.p.assistTemp||0}</span>
      </div>`;
      const linhaNota=(o,pos)=>`<div class="cmp-row ${o.ti===this.myTeam?'eu':''}">
        <span class="cmp-pos">${pos+1}º</span>
        <span class="cmp-nome">${this.esc(o.p.nome)} <span style="color:var(--muted);font-size:.85em">${o.timeAbrev||''}</span>${flag(o.ti)}</span>
        <span class="cmp-pts" style="color:${this.corNota(o.media)}">${o.media.toFixed(1)}</span>
      </div>`;
      body.innerHTML=`
        ${craque?`<div class="cmp-nota" style="border-color:var(--lemon)">
          ⭐ <b>Craque da última rodada:</b> ${this.esc(craque.nome)} —
          nota <b style="color:${this.corNota(craque.nota)}">${craque.nota.toFixed(1)}</b>${craque.gols>0?` · ${craque.gols} gol${craque.gols>1?'s':''}`:''}${craque.assist>0?` · ${craque.assist} assist.`:''}
        </div>`:''}
        <div class="cmp-grupo meu" data-tut="objetivos" style="margin-bottom:12px">
          <div class="cmp-grupo-h">🎯 Objetivos da temporada</div>
          <div class="obj-wrap">
            ${principalHTML}
            ${secHTML}
          </div>
        </div>
        <div class="cmp-grid">
          <div class="cmp-grupo meu" style="grid-column:1/-1">
            <div class="cmp-grupo-h">📉 Evolução do clube <span style="color:var(--muted);font-size:.8em">(por temporada)</span></div>
            <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;padding:10px 12px">
              <div><div style="color:var(--muted);font-size:.8em;margin-bottom:2px">Saldo — atual ${this.fmtM((atual?atual.saldo:0)/1e6)}</div>${this.sparkline(serie.map(h=>h.saldo),'var(--lemon)')}</div>
              <div><div style="color:var(--muted);font-size:.8em;margin-bottom:2px">Overall médio — atual ${atual?atual.ovMedio:'–'}</div>${this.sparkline(serie.map(h=>h.ovMedio),'#e8c547')}</div>
            </div>
          </div>
          <div class="cmp-grupo meu">
            <div class="cmp-grupo-h">⚽ Artilharia · ${nomeDiv}</div>
            ${arts.length?arts.map(linhaArt).join(''):'<div class="cmp-nota">Ainda não há gols nesta temporada.</div>'}
          </div>
          <div class="cmp-grupo meu">
            <div class="cmp-grupo-h">🅰️ Assistências · ${nomeDiv}</div>
            ${asts.length?asts.map(linhaAst).join(''):'<div class="cmp-nota">Ainda não há assistências nesta temporada.</div>'}
          </div>
          <div class="cmp-grupo">
            <div class="cmp-grupo-h">📈 Melhores notas <span style="color:var(--muted);font-size:.8em">(mín. 3 jogos)</span></div>
            ${notas.length?notas.map(linhaNota).join(''):'<div class="cmp-nota">Notas aparecem após alguns jogos disputados.</div>'}
          </div>
        </div>`;
      // A3: gancho de anúncio (Bloco B) — dobra o prêmio do objetivo concluído
      body.querySelectorAll('[data-objad]').forEach(b=>b.onclick=()=>{
        this.assistirAnuncioBonus(b.dataset.objad);
      });
      return;
    }
    // outras divisões: dados REAIS (this.ligas). Meu time não está aqui, mas mantemos o padrão.
    const liga=this.ligas&&this.ligas[aba];
    if(!liga){ body.innerHTML='<div class="cmp-nota">Esta divisão ainda não foi carregada.</div>'; return; }
    if(liga.formato.tipo==='grupos' && liga.grupos){
      // Série D vista de fora: mostra os 16 grupos
      body.innerHTML=`
        <div class="cmp-nota">Série ${aba} · fase de grupos · ${liga.rodada} rodada(s) disputada(s).</div>
        <div class="cmp-grid">
        ${liga.grupos.map((g,gi)=>{
          const cls=Competicao.classificarGrupo(liga.stats,g,i=>this.teams[i].nome);
          return `<div class="cmp-grupo">
            <div class="cmp-grupo-h">Grupo ${gi+1}</div>
            ${cls.map((s,pos)=>`<div class="cmp-row ${pos<Competicao.formatoDe('D').avancamPorGrupo?'classifica':''}">
              <span class="cmp-pos">${pos+1}º</span>
              <span class="cmp-nome">${this.teams[s.i].nome}</span>
              <span class="cmp-j">${s.j}j</span><span class="cmp-pts">${s.pts}</span>
            </div>`).join('')}
          </div>`;
        }).join('')}</div>`;
      return;
    }
    const ord=[...liga.stats].sort((a,b)=>b.pts-a.pts||(b.gp-b.gc)-(a.gp-a.gc)||b.gp-a.gp);
    const f=liga.formato;
    body.innerHTML=`
      <div class="cmp-nota">Série ${aba} · ${liga.rodada} rodada(s) disputada(s). ${aba==='A'?'':'Os '+f.acessos+' primeiros sobem. '}${f.rebaixa?'Os '+f.rebaixa+' últimos caem.':''}</div>
      <div class="cmp-grid"><div class="cmp-grupo">
        <div class="cmp-grupo-h">Série ${aba}</div>
        ${ord.map((s,pos)=>`<div class="cmp-row ${pos<f.acessos&&aba!=='A'?'classifica':(f.rebaixa&&pos>=ord.length-f.rebaixa?'rebaixa':'')}">
          <span class="cmp-pos">${pos+1}º</span>
          <span class="cmp-nome">${this.teams[s.i].nome}</span>
          <span class="cmp-j">${s.j}j</span><span class="cmp-pts">${s.pts}</span></div>`).join('')}
      </div></div>`;
  },

  /* ---------- C3: aba de RANKING (leitura pública + selo de suspeito) ---------- */
  async renderRanking(){
    const el=document.getElementById('tab-ranking'); if(!el) return;
    const meuNome=this.nomeTreinador();
    el.innerHTML=`<div class="rk-wrap">
      <div class="rk-head">
        <h2>🏆 Ranking de treinadores</h2>
        <button class="btn sm" id="rkReload">↻ Atualizar</button>
      </div>
      <p class="rk-sub">Score = títulos·1000 + acessos·400 + temporadas·100 + melhor divisão. Saves com progresso implausível ou sem assinatura aparecem <b>marcados</b> — não são removidos.</p>
      <div id="rkBody">${this.msgCarregando('Carregando ranking...')}</div>
    </div>`;
    const rec=document.getElementById('rkReload'); if(rec) rec.onclick=()=>this.renderRanking();

    if(this.convidado){
      document.getElementById('rkBody').innerHTML=
        `<div class="rk-empty">Entre com uma conta para o seu clube aparecer no ranking. O convidado não sobe score pro servidor.</div>`;
      return;
    }
    const linhas=await this.lerRanking(50);
    const body=document.getElementById('rkBody'); if(!body) return;
    if(linhas===null){ body.innerHTML=`<div class="rk-empty">Não foi possível carregar o ranking agora.</div>`; return; }
    if(!linhas.length){ body.innerHTML=`<div class="rk-empty">Ninguém no ranking ainda. Termine uma temporada para entrar.</div>`; return; }

    body.innerHTML=`<table class="rk-table"><thead><tr>
        <th class="l">#</th><th class="l">Treinador</th>
        <th>Score</th><th>🏆</th><th>⬆️</th><th>Temp.</th><th>Melhor</th>
      </tr></thead><tbody>${linhas.map((r,i)=>{
        const eu = !this.convidado && (r.treinador===meuNome);
        const susp = !!r.suspeito;
        const cls = [eu?'rk-eu':'', susp?'rk-susp':''].filter(Boolean).join(' ');
        const selo = susp ? `<span class="rk-selo" title="${(r.motivo_suspeita||'Progresso não verificado').replace(/"/g,'')}">⚠ suspeito</span>` : '';
        return `<tr class="${cls}">
          <td class="l">${i+1}</td>
          <td class="l">${this.esc(r.treinador||'—')} ${selo}</td>
          <td>${(r.score||0).toLocaleString('pt-BR')}</td>
          <td>${r.titulos||0}</td>
          <td>${r.acessos||0}</td>
          <td>${r.temporadas||0}</td>
          <td>Série ${r.melhor_divisao||'D'}</td>
        </tr>`;
      }).join('')}</tbody></table>`;
  },
  // escape mínimo p/ texto vindo do servidor (nomes de treinador)
  esc(s){ return String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); },
  msgCarregando(t){ return `<div class="rk-empty">${t}</div>`; },

  renderDados(){
    const el=document.getElementById('tab-dados');
    const conectado=this.teams.length>0;
    el.innerHTML=`
      <div class="panel dados-save">
        <div class="ptitle">💾 Sua carreira <span class="lbl">${this.convidado?'neste aparelho':'na sua conta'}</span></div>
        <div class="dados-info">
          <div><small>Slot</small><b>${this.slotAtual||'–'}</b></div>
          <div><small>Clube</small><b>${conectado&&this.teams[this.myTeam]?this.esc(this.teams[this.myTeam].nome):'–'}</b></div>
          <div><small>Temporada</small><b>${this.temporada||1} · ${this.rodada||0} rodada${this.rodada===1?'':'s'} jogada${this.rodada===1?'':'s'}</b></div>
          <div><small>Onde fica salvo</small><b>${this.convidado?'Navegador (convidado)':'Servidor (conta)'}</b></div>
        </div>
        <p class="hint">O jogo salva sozinho depois das rodadas (frequência nas Configurações). Faça um backup de vez em quando — principalmente no modo convidado, que vive só neste navegador.</p>
        <div class="btn-row">
          <button class="btn primary sm" id="btnSalvarAgora" ${conectado?'':'disabled'}>💾 Salvar agora</button>
          <button class="btn sm" id="btnExportTop" ${conectado?'':'disabled'}>⬇ Baixar backup</button>
          <button class="btn sm" id="btnImportTop">⬆ Restaurar backup</button>
        </div>
        <div id="saveStatus" class="status info">Nenhum save carregado nesta sessão.</div>
      </div>
      <details class="dados-avancado"><summary>⚙️ Avançado (desenvolvimento)</summary>
      <div class="grid-2">
        <div class="panel">
          <div class="ptitle">Fonte de dados <span class="lbl">Supabase</span></div>
          <p class="hint" style="margin-bottom:14px">Lê seus jogadores reais das tabelas <code>team</code> e <code>player</code>, com os atributos FM. O overall é calculado ao vivo pela posição.</p>
          <div class="field-in"><label>Supabase URL</label><input id="supUrl" placeholder="https://xxxx.supabase.co" value="https://leysofvftpgocigqqgzi.supabase.co"></div>
          <div class="field-in"><label>Publishable key</label><input id="supKey" placeholder="sb_publishable_..." value="sb_publishable_i5CqcTOw2U9amGelpwcuxg_d-nYXdxu"></div>
          <div class="btn-row"><button class="btn primary sm" id="btnConectar">Conectar</button></div>
          <div id="supStatus" class="status ${conectado?'ok':'info'}">${conectado?'Conectado: '+this.teams.length+' time(s).':'Aguardando conexão.'}</div>
        </div>
        <div class="panel">
          <div class="ptitle">Save <span class="lbl">Supabase + JSON</span></div>
          <p class="hint" style="margin-bottom:14px">O jogo salva no Supabase ao fim de cada rodada. Também dá pra salvar/carregar manual, ou exportar backup JSON.</p>
          <div class="btn-row">
            <button class="btn primary sm" id="btnSaveSup" ${conectado?'':'disabled'}>💾 Salvar no Supabase</button>
            <button class="btn sm" id="btnLoadSup" ${conectado?'':'disabled'}>📥 Carregar do Supabase</button>
          </div>
          <div class="btn-row" style="margin-top:8px">
            <button class="btn sm" id="btnExport" ${conectado?'':'disabled'}>⬇ Backup JSON</button>
            <button class="btn sm" id="btnImport">⬆ Importar JSON</button>
            <button class="btn sm danger" id="btnNovo" ${conectado?'':'disabled'}>Nova temporada</button>
          </div>
          <input type="file" id="fileImport" accept="application/json" class="hidden">
          ${conectado?`<div class="ctrl-group" style="margin-top:16px"><div class="h">Seu time</div>
            <div class="opt-row" id="pickMy">${this.teams.map((t,i)=>
              `<button class="opt ${i===this.myTeam?'active':''}" data-my="${i}">${t.abrev}</button>`).join('')}</div></div>`:''}
        </div>
      </div></details>`;
    const bsa=document.getElementById('btnSalvarAgora'); if(bsa) bsa.onclick=()=>this.salvarSupabase(false);
    const bet=document.getElementById('btnExportTop'); if(bet) bet.onclick=()=>this.exportSave();
    document.getElementById('btnImportTop').onclick=()=>document.getElementById('fileImport').click();
    const bss=document.getElementById('btnSaveSup'); if(bss)bss.onclick=()=>this.salvarSupabase(false);
    const bls=document.getElementById('btnLoadSup'); if(bls)bls.onclick=()=>this.carregarSupabase();
    document.getElementById('btnExport').onclick=()=>this.exportSave();
    document.getElementById('btnImport').onclick=()=>document.getElementById('fileImport').click();
    document.getElementById('fileImport').onchange=(ev)=>{
      const f=ev.target.files[0]; if(!f)return; const r=new FileReader();
      r.onload=()=>{ try{ this.importSave(JSON.parse(r.result)); }catch(e){ this.setStatus('saveStatus','err','Arquivo inválido'); } };
      r.readAsText(f); ev.target.value='';
    };
    document.getElementById('btnNovo').onclick=async()=>{ this.novaTemporadaCompleta(); };
    document.getElementById('btnConectar').onclick=async()=>{
      const url=document.getElementById('supUrl').value.trim(), key=document.getElementById('supKey').value.trim();
      if(!url||!key){ this.setStatus('supStatus','err','Preencha URL e key'); return; }
      this.setStatus('supStatus','info','Conectando…');
      try{ const prov=new SupabaseProvider(url,key); const teams=await prov.getTeams();
        this.provider=prov; await this.novaTemporada();
        this.renderShell(); this.showTab('escala');
        const nj=teams.reduce((s,t)=>s+t.players.length,0);
        this.setStatus('supStatus','ok',`Conectado! ${teams.length} times, ${nj} jogadores.`);
      }catch(e){ this.setStatus('supStatus','err','Falhou: '+e.message); }
    };
    if(conectado) el.querySelectorAll('[data-my]').forEach(b=>b.onclick=()=>{ this.myTeam=+b.dataset.my; this.renderShell(); });
  },

  setStatus(id,k,msg){ const e=document.getElementById(id); if(e){ e.className='status '+k; e.textContent=msg; } },

  /* ============ FIM DE TEMPORADA ============ */
  /* ---------- OUTRAS DIVISÕES (simulação leve, só para acompanhar) ----------
     Carrega apenas a lista de clubes das outras séries (sem jogadores) e simula
     os resultados a partir de uma força-base. Barato e suficiente para exibição. */
  // simula UM confronto (usando a força REAL dos onzes) e devolve o placar
  simularConfrontoReal(h, a){
    // Fase 0: mando percentual (+7%), coerente com o motor real.
    // mando: (1+M) na fatia de chances do modelo rápido dá o mesmo resultado do motor ao vivo (~44% × 27% × 29%)
    const fh=Math.pow(this.forcaBaseTime(h),Motor.EXP_FORCA)*Math.pow(1+Motor.MANDO_PCT,1), fa=Math.pow(this.forcaBaseTime(a),Motor.EXP_FORCA);
    const tot=Math.max(1,fh+fa);
    const gc=this.poisson((fh/tot)*2.6), gf=this.poisson((fa/tot)*2.6);
    return {gc, gf};
  },
  // avança UMA rodada de cada liga que NÃO é a do usuário (elencos reais).
  // Trata pontos corridos e, na Série D, a fase de grupos + mata-mata.
  simularOutrasDivisoes(){
    if(!this.ligas) return;
    Object.values(this.ligas).forEach(liga=>{
      if(liga.div===this.divisao) return;            // a do usuário é jogada de verdade
      this.avancarRodadaLiga(liga);
    });
  },
  // roda a próxima rodada pendente de uma liga (auto-simulada)
  avancarRodadaLiga(liga){
    if(liga.rodada < liga.fixtures.length){
      const jogos=liga.fixtures[liga.rodada]||[];
      const statOf=i=>liga.stats.find(s=>s.i===i);
      jogos.forEach(([h,a])=>{
        const {gc,gf}=this.simularConfrontoReal(h,a);
        if(liga.fase!=='ko'){
          const H=statOf(h), A=statOf(a); if(!H||!A) return;
          H.j++;A.j++; H.gp+=gc;H.gc+=gf; A.gp+=gf;A.gc+=gc;
          if(gc>gf){H.v++;A.d++;H.pts+=3;} else if(gf>gc){A.v++;H.d++;A.pts+=3;} else {H.e++;A.e++;H.pts++;A.pts++;}
        } else if(liga.mataMata){
          (liga.mataMata.resultados||(liga.mataMata.resultados=[])).push({h,a,gc,gf});
        }
      });
      liga.rodada++;
    }
    // acabaram as rodadas atuais → se é formato de grupos, avança de fase
    if(liga.rodada>=liga.fixtures.length && liga.formato.tipo==='grupos' && liga.fase!=='fim'){
      this.avancarFaseLiga(liga);
    }
  },
  // avanço de fase (grupos→mata-mata→...→campeão) de uma liga auto-simulada da Série D
  avancarFaseLiga(liga){
    const f=liga.formato;
    if(liga.fase==='grupos'){
      const pares=Competicao.montarMataMata(liga.grupos, liga.stats, i=>this.teams[i].nome, f.avancamPorGrupo);
      this.iniciarFaseKOLiga(liga, pares);
      return;
    }
    if(liga.fase==='ko' && liga.mataMata){
      const mm=liga.mataMata, venc=[], perd=[];
      mm.confrontos.forEach(cf=>{
        const jogos=(mm.resultados||[]).filter(r=>(r.h===cf[0]&&r.a===cf[1])||(r.h===cf[1]&&r.a===cf[0]));
        const r=Competicao.vencedorDoConfronto(cf[0],cf[1],jogos);
        venc.push(r.vencedor); perd.push(r.perdedor);
      });
      mm.historico=mm.historico||[];
      mm.historico.push({fase:Competicao.nomeFase(mm.confrontos.length*2), confrontos:mm.confrontos, vencedores:venc, perdedores:perd});
      if(mm.confrontos.length===4){ mm.eliminadosQuartas=perd; mm.semifinalistas=venc; }
      if(venc.length<=1){
        mm.campeao=venc[0]??null;
        const ac=Competicao.acessosSerieD(mm.semifinalistas||[], mm.eliminadosQuartas||[]);
        const repVenc=(ac.repescagem||[]).map(([x,y])=>
          Math.random()<(this.forcaDoTime(x)/(this.forcaDoTime(x)+this.forcaDoTime(y)))?x:y);
        mm.sobem=[...(mm.semifinalistas||[]), ...repVenc].slice(0,f.acessos);
        liga.fase='fim'; return;
      }
      const pares=[]; for(let i=0;i<venc.length;i+=2) pares.push([venc[i],venc[i+1]]);
      this.iniciarFaseKOLiga(liga, pares, mm);
    }
  },
  iniciarFaseKOLiga(liga, pares, mmAnterior){
    const ida=pares.map(([h,a])=>[h,a]);
    const volta=pares.map(([h,a])=>[a,h]);
    liga.fixtures.push(ida, volta);
    liga.mataMata={confrontos:pares, resultados:[],
      historico:(mmAnterior&&mmAnterior.historico)||[],
      eliminadosQuartas:(mmAnterior&&mmAnterior.eliminadosQuartas)||null,
      semifinalistas:(mmAnterior&&mmAnterior.semifinalistas)||null,
      faseNome:Competicao.nomeFase(pares.length*2)};
    liga.fase='ko';
  },
  poisson(lambda){
    let L=Math.exp(-lambda), k=0, p=1;
    do{ k++; p*=Math.random(); }while(p>L);
    return k-1;
  },

  // quem sobe e quem cai, conforme o formato da divisão
  destinosDaTemporada(){
    const f=this.formato||Competicao.formatoDe(this.divisao||'A');
    if(f.tipo==='grupos'){
      // Série D: sobem os 4 semifinalistas + 2 da repescagem. Sem rebaixamento.
      const classGrupos=(this.grupos||[]).map(g=>Competicao.classificarGrupo(this.stats,g,i=>this.teams[i].nome));
      const avancaram=[]; classGrupos.forEach(c=>c.slice(0,f.avancamPorGrupo).forEach(s=>avancaram.push(s.i)));
      // sem mata-mata jogado ainda: usa os melhores classificados como aproximação
      const mm=this.mataMata;
      const sobem=(mm&&mm.sobem&&mm.sobem.length)? mm.sobem : avancaram.slice(0,f.acessos);
      return {sobem, caem:[], avancaram, semRebaixamento:true,
              campeao:(mm&&mm.campeao!=null)?mm.campeao:null,
              historico:(mm&&mm.historico)||[]};
    }
    const ordem=this.classificacao();
    return {sobem:ordem.slice(0,f.acessos).map(s=>s.i),
            caem:ordem.slice(-f.rebaixa).map(s=>s.i),
            avancaram:null, semRebaixamento:false};
  },
  nomeDivisaoAcima(){ return ({B:'Série A',C:'Série B',D:'Série C'})[this.divisao]||null; },
  nomeDivisaoAbaixo(){ return ({A:'Série B',B:'Série C',C:'Série D'})[this.divisao]||null; },

  /* ============================================================
     MODAL FLK — overlay estilizado (substitui prompt/confirm/alert)
     opts: {titulo, corpoHTML, campos:[{id,label,tipo,valor,placeholder}],
            botoes:[{txt,tipo,onClick(vals)}], onClose}
     Retorna nada; a interação é via callbacks dos botões.
     ============================================================ */
  /* ====================================================================
     MODAL FLK — padrão ÚNICO para tudo que é importante e pede resposta
     (§6.3 do roadmap). Nunca usar alert/confirm/prompt nativos.
     opts: {titulo, corpoHTML, campos[], botoes[{txt,tipo,onClick}], onClose,
            fechavel:false  → decisão obrigatória (sem ✕, sem clique fora, sem Esc)
            fila:true       → se já houver um modal aberto, entra na fila e abre depois}
     Botões: onClick que retorna true mantém o modal aberto. Se o onClick abrir
     OUTRO modal (ex.: aviso de erro), o fechamento do primeiro não apaga o novo.
     ==================================================================== */
  modalFLK(opts){
    const id='flkModal';
    let ov=document.getElementById(id);
    if(ov && opts.fila){ (this._filaModais||(this._filaModais=[])).push(opts); return {fechar(){}, el:null, enfileirado:true}; }
    if(!ov){ ov=document.createElement('div'); ov.id=id; document.body.appendChild(ov); }
    const tok=String(this._flkTok=(this._flkTok||0)+1); ov.dataset.tok=tok;
    const fechavel=opts.fechavel!==false;
    const campos=(opts.campos||[]).map(c=>`
      <div class="flkm-field">
        <label for="flkm_${c.id}">${c.label||''}</label>
        <input id="flkm_${c.id}" type="${c.tipo||'text'}" value="${c.valor!=null?c.valor:''}"
          placeholder="${c.placeholder||''}" ${c.tipo==='number'?'inputmode="decimal"':''}>
      </div>`).join('');
    const botoes=(opts.botoes||[{txt:'OK',tipo:'primary'}]).map((b,idx)=>
      `<button class="btn ${b.tipo||'sm'}" data-flkm-btn="${idx}">${b.txt}</button>`).join('');
    ov.innerHTML=`<div class="flkm-bg"><div class="flkm-box" role="dialog" aria-modal="true" aria-labelledby="flkmT${tok}">
      ${fechavel?'<button class="fmodal-close" data-flkm-x aria-label="Fechar">✕</button>':''}
      <div class="flkm-title" id="flkmT${tok}">${opts.titulo||''}</div>
      ${opts.corpoHTML?`<div class="flkm-body">${opts.corpoHTML}</div>`:''}
      ${campos?`<div class="flkm-fields">${campos}</div>`:''}
      <div class="flkm-foot">${botoes}</div>
    </div></div>`;
    const ativo=()=>ov.isConnected && ov.dataset.tok===tok;
    const fechar=()=>{
      if(!ativo()) return;                       // já foi substituído por outro modal
      ov.remove(); document.removeEventListener('keydown',onKey);
      if(opts.onClose) opts.onClose();
      this._proximoDaFila();
    };
    const onKey=(e)=>{ if(e.key==='Escape' && fechavel && ativo()) fechar(); };
    document.addEventListener('keydown',onKey);
    const lerVals=()=>{ const v={}; (opts.campos||[]).forEach(c=>{
      const el=document.getElementById('flkm_'+c.id); v[c.id]=el?el.value:''; }); return v; };
    const x=ov.querySelector('[data-flkm-x]'); if(x) x.onclick=fechar;
    ov.querySelector('.flkm-bg').onclick=(e)=>{ if(fechavel && e.target.classList.contains('flkm-bg')) fechar(); };
    (opts.botoes||[{txt:'OK',tipo:'primary'}]).forEach((b,idx)=>{
      const el=ov.querySelector(`[data-flkm-btn="${idx}"]`); if(!el) return;
      el.onclick=()=>{ const keep=b.onClick?b.onClick(lerVals()):false; if(!keep) fechar(); };
    });
    if(opts.aoAbrir) try{ opts.aoAbrir(ov, fechar); }catch(e){ console.error(e); }
    // foco: primeiro campo, senão o botão principal (último)
    const foco=ov.querySelector('.flkm-field input')||ov.querySelector('.flkm-foot .btn:last-child');
    if(foco) try{ foco.focus({preventScroll:true}); }catch(e){}
    return {fechar, el:ov};
  },
  // abre o próximo modal da fila (se nenhum estiver aberto); quando a fila esvazia, roda _aposFila
  _proximoDaFila(){
    if(document.getElementById('flkModal')) return;
    const prox=(this._filaModais||[]).shift();
    if(prox){ prox.fila=false; this.modalFLK(prox); return; }
    const cbs=this._aposFila||[]; this._aposFila=[];
    cbs.forEach(fn=>{ try{ fn(); }catch(e){ console.error(e); } });
  },
  // roda fn quando não houver mais nenhum modal aberto nem na fila
  aposFila(fn){
    if(!document.getElementById('flkModal') && !(this._filaModais||[]).length) return fn();
    (this._aposFila||(this._aposFila=[])).push(fn);
  },
  // corpo padrão dos modais (mesmo visual das boas-vindas):
  // {topo:{escudo, nome, sub}, fala, destaque:{rotulo,titulo,desc,tom}, kpis:[{rotulo,valor,cor,id}], lista:[{a,b}], aviso, extraHTML, classe}
  cartaoDecisao(c){
    const e=v=>v==null?'':v;
    return `<div class="mf ${e(c.classe)}">
      ${c.topo?`<div class="mf-top">${c.topo.escudo?`<span class="mf-esc">${c.topo.escudo}</span>`:''}
        <div><div class="mf-nome">${e(c.topo.nome)}</div>${c.topo.sub?`<div class="mf-sub">${c.topo.sub}</div>`:''}</div></div>`:''}
      ${c.fala?`<p class="mf-fala">${c.fala}</p>`:''}
      ${c.destaque?`<div class="mf-destaque ${c.destaque.tom||''}">${c.destaque.rotulo?`<small>${c.destaque.rotulo}</small>`:''}
        <b>${e(c.destaque.titulo)}</b>${c.destaque.desc?`<span>${c.destaque.desc}</span>`:''}</div>`:''}
      ${c.lista&&c.lista.length?`<div class="mf-lista">${c.lista.map(l=>`<div><b>${l.a}</b><span>${e(l.b)}</span></div>`).join('')}</div>`:''}
      ${c.kpis&&c.kpis.length?`<div class="mf-kpis n${c.kpis.length}">${c.kpis.map(k=>`<div class="mf-kpi"><small>${k.rotulo}</small><b${k.id?` id="${k.id}"`:''}${k.cor?` style="color:${k.cor}"`:''}>${k.valor}</b></div>`).join('')}</div>`:''}
      ${c.aviso?`<div class="mf-aviso">${c.aviso}</div>`:''}
      ${e(c.extraHTML)}
    </div>`;
  },
  /* ---------- TELA DE CONFIGURAÇÕES (Bloco B) ---------- */
  abrirConfig(){
    const o=this.garantirOpcoes();
    const velLabels={0.5:'Lenta (0.5×)',1:'Normal (1×)',2:'Rápida (2×)',3:'Turbo (3×)'};
    const velBtns=this.VELOCIDADES.map(v=>
      `<button class="cfg-opt ${o.velocidade===v?'on':''}" data-cfg-vel="${v}">${velLabels[v]}</button>`).join('');
    const saveBtns=[1,3,5].map(n=>
      `<button class="cfg-opt ${o.autoSaveRodadas===n?'on':''}" data-cfg-save="${n}">A cada ${n} rodada${n>1?'s':''}</button>`).join('');
    const adFree=this.semAnuncios();
    const corpo=`
      <div class="cfg-sec">
        <div class="cfg-h">⏱️ Velocidade da partida</div>
        <div class="cfg-row">${velBtns}</div>
        <div class="cfg-hint">Controla o ritmo do relógio durante os jogos.</div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">🔊 Som</div>
        ${[['efeitos','Efeitos','apito, gol, torcida'],['musica','Música','toca no menu']].map(([k,rot,dica])=>`<div class="cfg-som"><span>${rot} <small>${dica}</small></span><div class="cfg-row">${[[0,'Mudo'],[0.35,'Baixo'],[0.7,'Médio'],[1,'Alto']].map(([v,l])=>`<button class="cfg-opt ${Math.abs(Som.cfg()[k]-v)<0.01?'on':''}" data-cfg-som="${k}" data-v="${v}">${l}</button>`).join('')}</div></div>`).join('')}
        <div class="cfg-hint">Fica salvo neste aparelho.</div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">💾 Salvamento automático</div>
        <div class="cfg-row">${saveBtns}</div>
        <div class="cfg-hint">Com que frequência o jogo salva sozinho após as rodadas.</div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">${adFree?'✅':'📺'} Anúncios</div>
        <div class="cfg-adbox">
          ${adFree
            ? `<div style="color:var(--lemon)">Você removeu os anúncios. Obrigado pelo apoio! 💚</div>`
            : `<div style="color:var(--gray2);line-height:1.6;margin-bottom:10px">Jogue de graça com anúncios opcionais, ou remova todos com uma compra única.</div>
               <button class="btn primary" data-cfg-buyad>Remover anúncios</button>`}
        </div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">🎤 Coletiva pós-jogo</div>
        <div class="cfg-row"><button class="cfg-opt ${o.coletiva?'on':''}" data-cfg-col="1">Ligada</button><button class="cfg-opt ${!o.coletiva?'on':''}" data-cfg-col="0">Desligada</button></div>
        <div class="cfg-hint">3 perguntas depois de cada jogo; as respostas mexem na moral e na diretoria.</div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">🤵 Recado do presidente</div>
        <div class="cfg-row"><button class="cfg-opt ${o.recado?'on':''}" data-cfg-rec="1">A cada rodada</button><button class="cfg-opt ${!o.recado?'on':''}" data-cfg-rec="0">Desligado</button></div>
        <div class="cfg-hint">Frase sobre o próximo jogo, meta, caixa e confiança antes de voltar pra formação.</div>
      </div>
      <div class="cfg-sec">
        <div class="cfg-h">🎓 Tutorial</div>
        <div class="cfg-row"><button class="cfg-opt" data-cfg-tut>Rever tutorial</button></div>
        <div class="cfg-hint">Mostra de novo as boas-vindas e o passo a passo da primeira rodada.</div>
      </div>
      ${this.teams.length&&!this.demitido?`<div class="cfg-sec">
        <div class="cfg-h">🚪 Carreira</div>
        <div class="cfg-row"><button class="cfg-opt" data-cfg-dem>Pedir demissão do clube</button></div>
      </div>`:''}`;
    this.modalFLK({ titulo:'⚙️ Configurações', corpoHTML:corpo,
      botoes:[{txt:'Fechar', tipo:'primary'}] });
    // liga os controles (modalFLK não tem hook pós-render)
    const wrap=document.getElementById('flkModal'); if(!wrap) return;
    wrap.querySelectorAll('[data-cfg-vel]').forEach(b=>b.onclick=()=>{
      o.velocidade=parseFloat(b.dataset.cfgVel); this.salvarSupabase&&this.salvarSupabase(true); this.abrirConfig(); });
    wrap.querySelectorAll('[data-cfg-save]').forEach(b=>b.onclick=()=>{
      o.autoSaveRodadas=parseInt(b.dataset.cfgSave,10); this.salvarSupabase&&this.salvarSupabase(true); this.abrirConfig(); });
    const tut=wrap.querySelector('[data-cfg-tut]'); if(tut) tut.onclick=()=>Tutorial.rever();
    wrap.querySelectorAll('[data-cfg-som]').forEach(b=>b.onclick=()=>{ Som.destravar(); Som.definir(b.dataset.cfgSom, +b.dataset.v);
      if(b.dataset.cfgSom==='efeitos') Som.tocar('apito'); this.abrirConfig(); });
    wrap.querySelectorAll('[data-cfg-rec]').forEach(b=>b.onclick=()=>{ o.recado=b.dataset.cfgRec==='1'; this.salvarSupabase&&this.salvarSupabase(true); this.abrirConfig(); });
    const dem=wrap.querySelector('[data-cfg-dem]'); if(dem) dem.onclick=()=>this.pedirDemissaoUI();
    wrap.querySelectorAll('[data-cfg-col]').forEach(b=>b.onclick=()=>{ o.coletiva=b.dataset.cfgCol==='1'; this.salvarSupabase&&this.salvarSupabase(true); this.abrirConfig(); });
    const buy=wrap.querySelector('[data-cfg-buyad]');
    if(buy) buy.onclick=()=>this.comprarRemoverAnuncios();
  },
  // fluxo de compra "remover anúncios" — PLACEHOLDER (Bloco B/C).
  // Hoje simula a compra e liga a flag local. Quando o billing entrar, este
  // método dispara a compra real e só liga adFree após o servidor confirmar
  // a posse (entitlement). NUNCA confiar só no cliente para isso.
  comprarRemoverAnuncios(){
    this.modalFLK({ titulo:'Remover anúncios',
      corpoHTML:`<div style="line-height:1.7">
        <p>Compra única que remove <b>todos os anúncios</b> do jogo, para sempre.</p>
        <p style="color:var(--muted);font-size:.85em">Sem assinatura. Sem pay-to-win — você não compra vantagem, só remove os anúncios.</p>
        <p style="color:var(--muted);font-size:.8em;margin-top:10px">⚠️ Placeholder: a compra real (loja + validação no servidor) entra num passo seguinte.</p>
      </div>`,
      botoes:[
        {txt:'Simular compra', tipo:'primary', onClick:()=>{
          // C2: a posse é concedida e VERIFICADA no servidor (não confiada ao cliente).
          if(this.convidado){
            this.avisoFLK('Faça login','A compra de remover anúncios fica na sua conta — entre para comprar (o convidado não tem posse na nuvem).','var(--loss)');
            return false;
          }
          this.registrarCompraRemoveAds('web').then(res=>{
            if(res.ok){
              this.salvarSupabase&&this.salvarSupabase(true);
              this.avisoFLK('Anúncios removidos','Obrigado pelo apoio! Os anúncios foram desativados. 💚','var(--lemon)');
            } else if(res.offline){
              this.avisoFLK('Sem conexão','Não foi possível falar com o servidor agora. Tente novamente.','var(--loss)');
            } else {
              this.avisoFLK('Falha na compra', res.motivo||'Tente novamente.','var(--loss)');
            }
          });
          return false;
        }},
        {txt:'Agora não', tipo:'sm'}
      ] });
  },

  // aviso simples estilo FLK (substitui alert)
  avisoFLK(titulo, msg, cor, extra){
    return this.modalFLK(Object.assign({titulo, corpoHTML:`<div class="mf"><div class="mf-msg" style="color:${cor||'var(--white)'}">${msg}</div></div>`,
      botoes:[{txt:'Entendido',tipo:'primary'}]}, extra||{}));
  },

  // modal de empréstimo (usa o modal FLK)
  abrirEmprestimoUI(){
    const disp=this.emprestimoDisponivel();
    if(disp<=0){ this.avisoFLK('Sem crédito','Seu clube já atingiu o limite de crédito.','var(--loss)'); return; }
    const dispM=(disp/1e6);
    this.modalFLK({
      titulo:'🏦 Empréstimo bancário',
      corpoHTML:this.cartaoDecisao({
        destaque:{rotulo:'Crédito disponível', titulo:this.fmtReais(disp), desc:'A parcela é debitada junto da folha, a cada 4 rodadas.'},
        kpis:[{rotulo:'Parcelas', valor:`${this.PARCELAS_EMPRESTIMO}x mensais`},
              {rotulo:'Juros', valor:`${Math.round(this.JUROS_EMPRESTIMO*100)}% no total`},
              {rotulo:'Seu caixa', valor:this.fmtReais(this.teams[this.myTeam].saldo||0)}],
      }),
      campos:[{id:'valor', label:`Valor (em milhões, até ${dispM.toFixed(1)})`, tipo:'number', placeholder:'ex: 3'}],
      botoes:[
        {txt:'Cancelar', tipo:'sm'},
        {txt:'Pedir crédito', tipo:'sm primary', onClick:(v)=>{
          const val=Math.round(parseFloat(String(v.valor).replace(',','.'))*1e6);
          const r=this.pedirEmprestimo(val);
          if(!r.ok){ this.avisoFLK('Não foi possível', r.msg,'var(--loss)'); return false; }
          this.salvarSupabase(true); this.renderShell(); this.showTab('financas');
          this.avisoFLK('✅ Crédito liberado', r.msg,'var(--lemon)');
          return false;
        }},
      ],
    });
  },

  abrirPodio(){
    const ordem=this.classificacao();
    let art=null;
    this.teams.forEach((t)=>t.players.forEach(p=>{
      const g=p.golsTemp||0;
      if(g>0 && (!art || g>art.gols)) art={nome:p.nome, gols:g, time:t};
    }));
    // melhor ataque da temporada (stats.gp já é por temporada e zera todo ano)
    const melhorAtq=[...this.stats].sort((a,b)=>(b.gp-a.gp)||(b.pts-a.pts))[0];
    const meu=ordem.findIndex(s=>s.i===this.myTeam);
    const meuStat=ordem[meu];
    const podiaco=[ordem[1],ordem[0],ordem[2]];

    let ov=document.getElementById('podioModal');
    if(!ov){ ov=document.createElement('div'); ov.id='podioModal'; document.querySelector('.wrap').appendChild(ov); }
    ov.innerHTML=`<div class="podio-bg"><div class="podio-box">
      <button class="fmodal-close" id="podClose">✕</button>
      <div class="podio-titulo">🏆 FIM DA TEMPORADA ${this.temporada||1}</div>
      <div class="podio-pedestais">
        ${podiaco.map((s,vi)=>{
          const t=this.teams[s.i], lugar=vi===1?1:vi===0?2:3;
          const alt=lugar===1?'150px':lugar===2?'110px':'88px';
          const medal=lugar===1?'🥇':lugar===2?'🥈':'🥉';
          return `<div class="podio-col">
            <div class="podio-team">${this.escudoHTML(t,40)}<div class="podio-nome">${t.nome}</div>
              <div class="podio-pts">${s.pts} pts</div></div>
            <div class="podio-pedestal ${lugar===1?'ouro':''}" style="height:${alt}">
              <span class="podio-medal">${medal}</span><span class="podio-lugar">${lugar}º</span>
            </div></div>`;
        }).join('')}
      </div>
      <div class="podio-stats">
        <div class="podio-card">
          <div class="podio-card-h">🎯 Melhor ataque</div>
          <div class="podio-card-b">${this.escudoHTML(this.teams[melhorAtq.i],24)} <b>${this.teams[melhorAtq.i].nome}</b></div>
          <div class="podio-card-sub">${melhorAtq.gp} gols marcados · ${(melhorAtq.gp/Math.max(1,melhorAtq.j)).toFixed(2)}/jogo</div>
        </div>
        <div class="podio-card">
          <div class="podio-card-h">⚽ Artilheiro</div>
          <div class="podio-card-b">${art?`<b>${art.nome}</b> — ${art.gols} gols`:'—'}</div>
          <div class="podio-card-sub">${art?art.time.nome:''}</div>
        </div>
        ${(()=>{ const d=this.destinosDaTemporada();
          const subiu=d.sobem.includes(this.myTeam), caiu=d.caem.includes(this.myTeam);
          const avancou=d.avancaram? d.avancaram.includes(this.myTeam):false;
          const gi=this.indiceDoGrupo(this.myTeam);
          const ondeTxt = gi>=0? `Grupo ${gi+1} · ${meu+1}º lugar` : `${meu+1}º lugar`;
          const tag = subiu?' · ⬆️ ACESSO!' : caiu?' · 🔻 Rebaixado' : avancou?' · ✅ Classificado' : '';
          return `<div class="podio-card ${subiu||avancou?'destaque-g':caiu?'destaque-r':''}">
            <div class="podio-card-h">📊 Sua campanha</div>
            <div class="podio-card-b"><b>${ondeTxt}</b> · ${meuStat.pts} pts</div>
            <div class="podio-card-sub">${meuStat.v}V ${meuStat.e}E ${meuStat.d}D · SG ${meuStat.gp-meuStat.gc>0?'+':''}${meuStat.gp-meuStat.gc}${tag}</div>
          </div>`; })()}
      </div>
      <div class="podio-zonas">
        ${(()=>{ const d=this.destinosDaTemporada();
          const acima=this.nomeDivisaoAcima(), abaixo=this.nomeDivisaoAbaixo();
          const linha=(ti,pos)=>`<div class="podio-zona-row">${pos!=null?`<span>${pos}</span>`:''} ${this.escudoHTML(this.teams[ti],16)} ${this.teams[ti].nome}</div>`;
          const colSobe=`<div class="podio-zona">
            <div class="podio-zona-h zona-liberta">⬆️ Acesso${acima?' à '+acima:''} (${d.sobem.length})</div>
            ${d.sobem.length? d.sobem.map((ti,i)=>linha(ti,i+1)).join('') : '<div class="podio-zona-row">—</div>'}
          </div>`;
          const colCai=d.semRebaixamento
            ? `<div class="podio-zona">
                 <div class="podio-zona-h">🛡️ Sem rebaixamento</div>
                 <div class="podio-zona-row" style="line-height:1.7">A Série D é a última divisão.<br>
                   Quem chegou à 2ª fase garante vaga no ano seguinte.</div>
                 ${d.avancaram?`<div class="podio-zona-row"><b>${d.avancaram.length}</b> times avançaram da 1ª fase</div>`:''}
               </div>`
            : `<div class="podio-zona">
                 <div class="podio-zona-h zona-reba">🔻 Rebaixamento${abaixo?' para a '+abaixo:''} (${d.caem.length})</div>
                 ${d.caem.map((ti,i)=>linha(ti,ordem.length-d.caem.length+1+i)).join('')}
               </div>`;
          return colSobe+colCai;
        })()}
      </div>
      <div class="podio-foot"><button class="btn primary" id="podNova">Nova temporada ▶</button></div>
    </div></div>`;
    document.getElementById('podClose').onclick=()=>ov.remove();
    document.getElementById('podNova').onclick=()=>{ ov.remove(); this.abrirDiagnostico(); };
    ov.querySelector('.podio-bg').onclick=(e)=>{ if(e.target.classList.contains('podio-bg')) ov.remove(); };
  },

  // ---------- DEMISSÃO ----------
  // Chamado quando a confiança bate no corte. O treinador fica LIVRE no mercado.
  abrirDemissao(){
    this.demitido=true;
    const t=this.teams[this.myTeam];
    const porUltimato=this._motivoDemissao==='ultimato'; this._motivoDemissao=null; this.ultimato=null;
    this.modalFLK({titulo:'🚪 Você foi demitido', fechavel:false,
      corpoHTML:this.cartaoDecisao({
        topo:t?{escudo:this.escudoHTML(t,48), nome:this.esc(t.nome), sub:`Série ${this.divisao||'D'} · Temporada ${this.temporada}`}:null,
        fala:porUltimato
          ? '🤵 “Combinamos 3 rodadas, professor. O prazo acabou e a situação não mudou. Vamos seguir outro caminho.”'
          : '🤵 “Agradecemos o trabalho, professor, mas a diretoria decidiu encerrar o seu ciclo no clube.”',
        destaque:{rotulo:'Livre no mercado', titulo:'Recomece por baixo', desc:'Um bom treinador sempre recebe novas propostas. Assuma outro clube e prove seu valor de novo.', tom:'alerta'},
        kpis:[{rotulo:'Confiança final', valor:`${Math.round(this.confianca)}/100`, cor:'var(--loss)'},
              {rotulo:'Corte do clube', valor:String(this.corteDemissao())}],
      }),
      botoes:[
        {txt:'Voltar ao menu', tipo:'sm', onClick:()=>{ Menu.iniciar(); }},
        {txt:'Procurar novo clube ▸', tipo:'primary', onClick:()=>{ this.procurarNovoClube(); }},
      ]});
  },
  // treinador livre assume um novo clube fraco (mesmo arco de carreira do início)
  procurarNovoClube(){
    // reaproveita o fluxo de "novo jogo" do Menu, no mesmo slot de save
    Menu.slot=this.slotAtual;
    Menu.user=this.userId?{id:this.userId}:null;
    Menu.convidado=this.convidado;
    Menu.retomarNovaCarreira();
  },

  // destinos (sobem/caem) de UMA liga qualquer (não só a do usuário)
  destinosDaLiga(liga){
    const f=liga.formato;
    if(f.tipo==='grupos'){
      const classG=(liga.grupos||[]).map(g=>Competicao.classificarGrupo(liga.stats,g,i=>this.teams[i].nome));
      const avancaram=[]; classG.forEach(c=>c.slice(0,f.avancamPorGrupo).forEach(s=>avancaram.push(s.i)));
      const mm=liga.mataMata;
      const sobem=(mm&&mm.sobem&&mm.sobem.length)?mm.sobem:avancaram.slice(0,f.acessos);
      return {sobem, caem:[], semRebaixamento:true};
    }
    const ord=[...liga.stats].sort((a,b)=>b.pts-a.pts||(b.gp-b.gc)-(a.gp-a.gc)||b.gp-a.gp);
    return {sobem:ord.slice(0,f.acessos).map(s=>s.i),
            caem:ord.slice(-f.rebaixa).map(s=>s.i), semRebaixamento:false};
  },
  // PIPELINE: aplica acesso/rebaixamento em team.divisao para TODAS as divisões.
  // Regra de casamento: os que sobem da divisão de baixo trocam de lugar com os
  // que caem da de cima (mesma quantidade), preservando o tamanho de cada série.
  aplicarAcessoRebaixamento(){
    const ordemDiv=['A','B','C','D'];   // A no topo, D embaixo
    const mudancas=[];                  // {ti, de, para}
    for(let k=0;k<ordemDiv.length-1;k++){
      const cima=ordemDiv[k], baixo=ordemDiv[k+1];
      const ligaCima=this.ligas[cima], ligaBaixo=this.ligas[baixo];
      if(!ligaCima||!ligaBaixo) continue;
      const sobem=this.destinosDaLiga(ligaBaixo).sobem||[];
      const caem =this.destinosDaLiga(ligaCima).caem||[];
      const n=Math.min(sobem.length, caem.length);
      for(let m=0;m<n;m++){
        mudancas.push({ti:sobem[m], de:baixo, para:cima});
        mudancas.push({ti:caem[m],  de:cima,  para:baixo});
      }
    }
    // aplica (depois do loop, pra não bagunçar as leituras acima)
    mudancas.forEach(mc=>{ if(this.teams[mc.ti]) this.teams[mc.ti].divisao=mc.para; });
    return mudancas;
  },

  novaTemporadaCompleta(){
    this.registrarHistoricoClube();   // A2: fecha o retrato da temporada que terminou
    // A3: avalia a meta da diretoria ANTES de trocar de divisão (usa o destino da minha liga)
    const minhaLiga=this.ligas&&this.ligas[this.divisao];
    if(minhaLiga){ this._resultadoPrincipal=this.avaliarPrincipal(this.destinosDaLiga(minhaLiga)); }
    // C3: contabiliza carreira ANTES de virar (usa a temporada que terminou).
    // Título: fui campeão da minha liga (mata-mata) ou 1º nos pontos corridos.
    const car=this.garantirCarreira();
    // campeão: mata-mata (Série D) tem campeao explícito; pontos corridos = 1º colocado.
    let fuiCampeao=false;
    if(minhaLiga && minhaLiga.mataMata && minhaLiga.mataMata.campeao!=null){
      fuiCampeao = (minhaLiga.mataMata.campeao===this.myTeam);
    } else {
      const ordem=this.classificacao();
      fuiCampeao = !!(ordem && ordem.length && ordem[0].i===this.myTeam);
    }
    if(fuiCampeao) car.titulos++;
    this.temporada=(this.temporada||1)+1;
    // 1) aplica acesso/rebaixamento de TODAS as divisões (times trocam de série)
    const mudancas=this.aplicarAcessoRebaixamento();
    this.envelhecerContratos();          // contratos perdem 12 meses; a IA renova os que venceram
    this._relAposentadoria=this.aplicarAposentadorias();   // veteranos param; sobe um garoto da base
    this.envelhecerJogadores();          // todo mundo +1 ano
    const meuMov=mudancas.find(m=>m.ti===this.myTeam);
    if(meuMov && meuMov.para<meuMov.de) car.acessos++;   // C3: subi de divisão = acesso
    // 2) gols/jogos de CARREIRA acumulam; os da TEMPORADA zeram; disciplina/energia idem
    this.teams.forEach(t=>t.players.forEach(p=>{
      p.energia=100; delete p.lesionado;
      p.golsTemp=0; p.jogosTemp=0; p.assistTemp=0;
      p.amarelos=0; delete p.suspenso; delete p._motivoSusp;
      // A1: notas são por temporada — zeram junto com gols/jogos
      p._somaNotas=0; p._qtdNotas=0; delete p._melhorNota; delete p._notaRodada;
      p._ovBase=Rating.overallGlobal(p);   // item 4: base da tendência de overall
    }));
    this.tempEncerrada=false;
    // 3) remonta a temporada inteira (todas as ligas) com as divisões já atualizadas
    this.montarTemporada();
    this.objetivos=Objetivos.novaTemporada(this.divisao);   // A3: novos objetivos p/ a divisão atual
    this.ultimato=null; this._reuniaoFeita=false;            // temporada nova, crise nova
    this._objetivosConcluidos=[];
    this.criarEstadual();                                    // pré-temporada: estadual opcional
    this.renderShell(); this.showTab('arena');
    this.salvarSupabase(true);
    const msg = meuMov
      ? (meuMov.para<meuMov.de ? `⬆️ Acesso! Agora você disputa a Série ${meuMov.para}.`
                               : `🔻 Rebaixado para a Série ${meuMov.para}.`)
      : `Temporada ${this.temporada} iniciada!`;
    // prêmio em dinheiro por acesso (sobe = divisão de letra menor)
    if(meuMov && meuMov.para<meuMov.de){ this.premiarAcesso(meuMov.para); Som.tocar('titulo'); }
    this.setStatus('saveStatus','ok',msg);
    if(meuMov) setTimeout(()=>this.avisoFLK(meuMov.para<meuMov.de?'⬆️ Acesso!':'🔻 Rebaixamento', msg, meuMov.para<meuMov.de?'var(--lemon)':'var(--loss)',{fila:true}),50);
    const rel=this._relAposentadoria;
    if(rel && rel.base.length) setTimeout(()=>this.modalFLK({fila:true, titulo:'🌱 Sobe da base', corpoHTML:this.cartaoDecisao({
        destaque:{rotulo:'No lugar dos aposentados', titulo:`${rel.base.length} garoto${rel.base.length>1?'s':''} no profissional`, desc:'Começam no banco. Dê minutos pra eles evoluírem.'},
        lista:rel.base.map(j=>({a:this.esc(j.nome), b:`${j.idade} anos · ${Motor.melhorGeral(j).pos} · força ${j.forca}`}))}),
      botoes:[{txt:'Bora',tipo:'primary'}]}),60);
    // C3: manda o score pro ranking (servidor roda plausibilidade e carimba suspeito).
    this.submeterRanking().catch(()=>{});
  },

  // reinício de temporada num clube específico (usado na DEMISSÃO)
  reiniciarTemporadaPara(ti){
    this.myTeam=ti; this.squadView=ti;
    this.teams.forEach(t=>t.players.forEach(p=>{
      p.energia=100; delete p.lesionado; p.golsTemp=0; p.jogosTemp=0; p.assistTemp=0;
      p.amarelos=0; delete p.suspenso; delete p._motivoSusp;
      p._somaNotas=0; p._qtdNotas=0; delete p._melhorNota; delete p._notaRodada;
      p._ovBase=Rating.overallGlobal(p);   // item 4: base da tendência de overall
    }));
    this.tempEncerrada=false;
    this.objetivos=Objetivos.novaTemporada(this.divisao);   // A3
    this.ultimato=null; this._reuniaoFeita=false; this.histConf=[];
    this._objetivosConcluidos=[];
    this.montarTemporada();
  },
  // esconde o jogo e reexibe o container de pré-jogo (para a tela de demissão)
  esconderJogo(){
    const gw=document.getElementById('gameWrap'); if(gw) gw.classList.add('hidden');
  },

  /* ============ SAVE ============ */
  // snapshot serializável do estado do jogo
  snapshot(){
    // v6: identidade por pid (id do banco) → sobrevive a transferências.
    // 'composicao' = pids em cada time; 'jogadoresById' = estado por pid.
    const jogadoresById={};
    this.teams.forEach(t=>t.players.forEach(p=>{ jogadoresById[p.pid]=this.jogadorParaSave(p); }));
    const snap={
      versao:7, temporada:this.temporada||1,
      // --- Fase 1: metadados de SaveSchema (validados no load) ---
      schemaVersion:this.SCHEMA_VERSION, gameVersion:this.GAME_VERSION,
      createdAt:this._saveCreatedAt||new Date().toISOString(),
      updatedAt:new Date().toISOString(),
      rodada:this.rodada, dia:this.dia, myTeam:this.myTeam,
      stats:this.stats, resultados:this.resultados,
      histClube:this.histClube||[],   // A2: série histórica do meu clube
      objetivos:this.objetivos||null,  // A3: pacote de objetivos da temporada
      carreira:this.garantirCarreira(),// C3: contadores de carreira (títulos/acessos) p/ o ranking
      opcoes:this.garantirOpcoes(),    // Bloco B: preferências do jogador
      composicao:this.teams.map(t=>t.players.map(p=>p.pid)),  // quem está em cada time
      gerados:this.teams.flatMap(t=>t.players.filter(p=>p._gerado).map(p=>this.dadosGerado(p))),   // v11: garotos da base
      grupos:this.grupos||null, fase:this.fase||'pontos', divisao:this.divisao||null,
      mataMata:this.mataMata||null,
      jogadoresById,
      // finanças: saldo por time + extrato do meu time + controle de mês
      saldos:this.teams.map(t=>t.saldo||0),
      extrato:this.extrato||[], ultimoMesPago:this.ultimoMesPago||0,
      cfg:this.cfg, fixtures:this.fixtures,
      // --- v7: pipeline de divisões, ligas paralelas, confiança e empréstimo ---
      divisoesTime:this.teams.map(t=>t.divisao),   // divisão atual de cada time (pipeline)
      ligas:this.serializarLigas(),
      confianca:this.confianca!=null?this.confianca:this.CONF_INICIAL,
      demitido:!!this.demitido,
      histConf:this.histConf||[], ultimato:this.ultimato||null, reuniaoFeita:!!this._reuniaoFeita,   // reunião com a diretoria
      torcida:this.humorTorcida(),                                   // humor da torcida
      emprestimo:this.emprestimo||null,
      leiloes:this.leiloes||[], ofertasRecebidas:this.ofertasRecebidas||[],   // mercado: leilões e propostas pendentes
      estadual:this.estadual||null,                                  // estadual de pré-temporada
      // --- v9: forma recente de cada time (5 últimas notas + V/E/D) ---
      formaTimes:this.teams.map(t=>({n:t._notas5||[], r:t._forma5||[]})),
      // --- v13: campo reservado pra cosméticos (vazio até o recurso existir) ---
      itensUsuario:this.garantirItensUsuario(),
      bonus:this.garantirBonus(),                                    // B1 extra: fisioterapia/olheiro usados + potenciais revelados
    };
    snap.checksum=this._checksum(snap);
    return snap;
  },
  // D3 (v12): estado de UM jogador no save, enxuto. Campos no valor padrão são
  // omitidos. Atributos: jogador do banco guarda só `ev` (atributos que evoluíram,
  // valor decimal truncado em 4 casas) + `an` (já ancorado); teto/overall inicial/
  // growth são recalculados no load a partir dos atributos do banco (determinístico).
  // Garoto da base (sem base no banco) segue no formato completo.
  jogadorParaSave(p){
    const o={numero:p.numero, idade:p.idade, contratoMeses:p.contratoMeses, valor:p.valor, salario:p.salario};   // v14: salário salvo (antes se perdia)
    const put=(k,v,def)=>{ if(v==null || v===def || (Array.isArray(v)&&!v.length)) return; o[k]=v; };
    put('energia',Math.round(p.energia),100); put('gols',p.gols,0); put('jogos',p.jogos,0); put('lesionado',p.lesionado,0);
    put('golsTemp',p.golsTemp,0); put('jogosTemp',p.jogosTemp,0); put('assist',p.assist,0); put('assistTemp',p.assistTemp,0);
    put('amarelos',p.amarelos,0); put('expulsoes',p.expulsoes,0); put('suspenso',p.suspenso,0); put('motivoSusp',p._motivoSusp,'');
    put('somaNotas',p._somaNotas,0); put('qtdNotas',p._qtdNotas,0); put('melhorNota',p._melhorNota,0); put('notaRodada',p._notaRodada,0);
    put('moral',p.moral,65); put('semJogar',p._semJogar,0); put('chegou',p._chegou,null); put('notas5',p._notas5,null); put('ovBase',p._ovBase,null); put('aVenda',p.aVenda,false);
    if(!p._attrsBase){
      Object.assign(o,{attrs:p.attrs, attrsDec:p.attrsDec, mkt:p._mktFactor, ovIni:p._ovInicialNat, growth:p._growth, capAttr:p._capAttr});
      return o;
    }
    if(p._ancora && p.attrsDec){
      o.an=1; const ev={}, b=p._attrsBase;
      for(const a in p.attrsDec){ const v=p.attrsDec[a]; if(v!==b[a]){ const k=ATTR_ORDEM.indexOf(a); ev[k>=0?k:a]=Math.floor(v*1e3)/1e3; } }
      if(Object.keys(ev).length) o.ev=ev;
    }
    if(p._mktFactor!=null && p._mktFactor!==1) o.mkt=Math.round(p._mktFactor*1e4)/1e4;
    return o;
  },
  // aplica o estado salvo de UM jogador (v12 enxuto ou formato antigo completo)
  aplicarJogadorSave(p, sp){
    p.numero=sp.numero; p.energia=sp.energia!=null?sp.energia:100; p.gols=sp.gols||0; p.jogos=sp.jogos||0;
    p.golsTemp=sp.golsTemp||0; p.jogosTemp=sp.jogosTemp||0;
    p.assist=Math.max(0,+sp.assist||0); p.assistTemp=Math.max(0,+sp.assistTemp||0);   // v10 (v9 → 0)
    if(sp.idade!=null && isFinite(+sp.idade)) p.idade=Math.max(15,Math.min(45,+sp.idade));   // v11
    p.amarelos=sp.amarelos||0; p.expulsoes=sp.expulsoes||0;
    p._somaNotas=sp.somaNotas||0; p._qtdNotas=sp.qtdNotas||0;
    p.moral=(sp.moral!=null)?sp.moral:65; p._semJogar=sp.semJogar||0;   // A4
    p._ovBase=(sp.ovBase!=null)?sp.ovBase:null;   // item 4
    if(sp.chegou && isFinite(+sp.chegou.t) && isFinite(+sp.chegou.r)) p._chegou={t:+sp.chegou.t, r:+sp.chegou.r}; else delete p._chegou;   // revenda travada
    p._notas5=Forma.sanearNotas(sp.notas5);       // v9 (save v8 → lista vazia)
    if(sp.melhorNota) p._melhorNota=sp.melhorNota; else delete p._melhorNota;
    if(sp.notaRodada) p._notaRodada=sp.notaRodada; else delete p._notaRodada;
    if(sp.suspenso>0){ p.suspenso=sp.suspenso; p._motivoSusp=sp.motivoSusp||''; } else { delete p.suspenso; delete p._motivoSusp; }
    if(sp.lesionado) p.lesionado=sp.lesionado; else delete p.lesionado;
    if(sp.contratoMeses!=null) p.contratoMeses=sp.contratoMeses;
    if(isFinite(+sp.salario) && +sp.salario>0) p.salario=Math.min(5000, Math.max(1, +sp.salario));   // v14 (save ≤ v13: fica o da força)
    if(sp.valor!=null) p.valor=sp.valor;
    p.aVenda=sp.aVenda||false;
    if(sp.attrs){   // formato completo (saves ≤ v11 e garotos da base)
      p.attrs=sp.attrs;
      p.attrsDec=sp.attrsDec||Object.assign({},sp.attrs);
      p._ovInicialNat=sp.ovIni; p._growth=sp.growth; p._capAttr=sp.capAttr;
      p._mktFactor=sp.mkt!=null?sp.mkt:1.0;
      p._ancora=(sp.ovIni!=null && sp.capAttr!=null);
    } else {        // v12 enxuto: parte dos atributos do banco
      const base=p._attrsBase||p.attrs;
      p.attrs={...base}; p._ancora=false; p._growth=null; p._ovInicialNat=null; p._capAttr=null; p.attrsDec=null;
      if(sp.an){
        Evolucao.inicializar(p);   // teto/overall inicial/growth: mesma conta, mesmos atributos do banco
        const ev=(sp.ev&&typeof sp.ev==='object')?sp.ev:{};
        for(const k in ev){ const v=+ev[k], a=/^\d+$/.test(k)?ATTR_ORDEM[+k]:k; if(!a || !(a in base) || !isFinite(v)) continue;
          const c=Math.max(1,Math.min(100,v)); p.attrsDec[a]=c; p.attrs[a]=Math.floor(c); }
      }
      p._mktFactor=(sp.mkt!=null && isFinite(+sp.mkt))?+sp.mkt:1.0;
    }
    Evolucao.recalcForca(p);
  },
  // checksum leve e determinístico (djb2) sobre o corpo do save, ignorando o
  // próprio campo checksum. Serve para detectar corrupção/adulteração acidental —
  // NÃO é segurança (o cliente pode recalcular). A validação de verdade é server-side.
  _checksum(obj){
    const str=JSON.stringify(obj, (k,v)=> k==='checksum'? undefined : v);
    let h=5381; for(let i=0;i<str.length;i++){ h=((h<<5)+h+str.charCodeAt(i))>>>0; }
    return h.toString(16);
  },

  /* ===================== BLOCO C / C1 — ASSINATURA DO SAVE =====================
     Objetivo: barrar o cheat TRIVIAL (App.teams[x].saldo=999 no console + salvar).
     Não é inquebrável — o segredo mora no arquivo que entregamos. A meta é subir
     de "editável em 5s" para "chato o bastante" pro casual, e produzir o insumo
     `_saveAssinado` que o ranking (C3) usa pra decidir plausibilidade.
     Assinatura = HMAC-SHA256(estado) via Web Crypto, sobre o JSON canônico do
     snapshot. Guardada no ENVELOPE do save (fora do estado), não dentro dele. */
  SAVE_SECRET:'cfc_v1_a7Q2-nEon-Lemon-D2FF00-!catimba',   // segredo embutido (ofuscação, não cofre)
  _cryptoOk(){ return typeof crypto!=='undefined' && crypto.subtle && typeof TextEncoder!=='undefined'; },
  // JSON canônico: chaves ordenadas, ignorando o checksum interno, pra a assinatura
  // ser estável independentemente da ordem de serialização.
  _canonical(obj){
    // só CICLO vira null (objeto que já está no caminho da recursão). Referência
    // repetida (ex.: fixtures/stats/grupos no topo E dentro de ligas) é serializada
    // por inteiro — senão a assinatura não sobrevive ao JSON (que duplica as cópias).
    const caminho=new WeakSet();
    const ord=(v)=>{
      if(v && typeof v==='object'){
        if(caminho.has(v)) return null;
        caminho.add(v);
        const r = Array.isArray(v) ? v.map(ord)
          : Object.keys(v).filter(k=>k!=='checksum').sort().reduce((o,k)=>{ o[k]=ord(v[k]); return o; },{});
        caminho.delete(v);
        return r;
      }
      return v;
    };
    return JSON.stringify(ord(obj));
  },
  async _hmac(str){
    if(!this._cryptoOk()) return null;
    const enc=new TextEncoder();
    const key=await crypto.subtle.importKey('raw', enc.encode(this.SAVE_SECRET),
      {name:'HMAC',hash:'SHA-256'}, false, ['sign']);
    const sig=await crypto.subtle.sign('HMAC', key, enc.encode(str));
    return Array.from(new Uint8Array(sig)).map(b=>b.toString(16).padStart(2,'0')).join('');
  },
  // assina um snapshot: devolve a hex da HMAC (ou null se o ambiente não tiver crypto)
  async assinarSnapshot(snap){ return await this._hmac(this._canonical(snap)); },
  // confere: recomputa a HMAC e compara. Sem crypto ou sem sig => não-assinado.
  async conferirAssinatura(snap, sig){
    if(!sig || !this._cryptoOk()) return false;
    const calc=await this._hmac(this._canonical(snap));
    return !!calc && calc===sig;
  },
  // valida um snapshot ANTES de aplicá-lo. Retorna {ok, motivo}.
  // Trata o save como dado NÃO confiável (pode vir de import de arquivo).
  validateSnapshot(s){
    if(!s || typeof s!=='object') return {ok:false, motivo:'save vazio ou inválido'};
    // versão de schema: aceita a atual e as anteriores conhecidas (retrocompat)
    const sv=s.schemaVersion|| (s.versao? s.versao : 0);
    if(sv> this.SCHEMA_VERSION) return {ok:false, motivo:`save de versão ${sv} mais nova que o jogo (${this.SCHEMA_VERSION}) — atualize o jogo`};
    // campos estruturais mínimos
    if(!Array.isArray(this.teams)||!this.teams.length) return {ok:false, motivo:'nenhum time carregado do banco'};
    const nT=this.teams.length;
    if(s.myTeam==null || s.myTeam<0 || s.myTeam>=nT) return {ok:false, motivo:`myTeam inválido (${s.myTeam})`};
    if(s.rodada!=null && (s.rodada<0 || s.rodada>1000)) return {ok:false, motivo:`rodada fora de faixa (${s.rodada})`};
    if(s.temporada!=null && (s.temporada<1 || s.temporada>10000)) return {ok:false, motivo:`temporada fora de faixa (${s.temporada})`};
    if(s.confianca!=null && (s.confianca<0 || s.confianca>100)) return {ok:false, motivo:`confiança fora de 0..100 (${s.confianca})`};
    // composição: pids têm que existir no banco carregado; nenhum time pode ficar vazio
    if(s.composicao){
      if(!Array.isArray(s.composicao)) return {ok:false, motivo:'composição malformada'};
      const pidsBanco=new Set(); this.teams.forEach(t=>t.players.forEach(p=>pidsBanco.add(p.pid)));
      (Array.isArray(s.gerados)?s.gerados:[]).forEach(g=>{ if(g && +g.pid<0) pidsBanco.add(+g.pid); });   // v11
      let vazios=0, desconhecidos=0;
      s.composicao.forEach(pids=>{
        if(!Array.isArray(pids) || pids.length===0){ vazios++; return; }
        pids.forEach(pid=>{ if(!pidsBanco.has(pid)) desconhecidos++; });
      });
      // base desatualizada: muitos pids sumiram → save incompatível
      if(desconhecidos>0 && desconhecidos> pidsBanco.size*0.5)
        return {ok:false, motivo:'base de jogadores mudou muito desde este save (pids ausentes)'};
      // time sem nenhum jogador → estado quebrado
      if(vazios>0) return {ok:false, motivo:`${vazios} time(s) ficariam sem jogadores`};
    }
    // atributos e energia dentro da faixa (amostra: se algo veio 0..100 estourado)
    if(s.jogadoresById){
      for(const pid in s.jogadoresById){
        const sp=s.jogadoresById[pid];
        if(sp.energia!=null && (sp.energia<0 || sp.energia>100)) return {ok:false, motivo:`energia inválida no pid ${pid}`};
        if(!sp || typeof sp!=='object') return {ok:false, motivo:`jogador malformado no pid ${pid}`};
        for(const campo of ['attrs','ev']) if(sp[campo]){ for(const k in sp[campo]){ const v=sp[campo][k]; if(typeof v==='number' && (v<0||v>100)) return {ok:false, motivo:`atributo ${k} fora de 0..100 no pid ${pid}`}; } }
      }
    }
    // checksum: se presente, confere. Divergência = corrupção (aviso, não bloqueio fatal).
    if(s.checksum){
      const calc=this._checksum(s);
      if(calc!==s.checksum) return {ok:true, motivo:'checksum não confere (save possivelmente editado)', aviso:true};
    }
    return {ok:true};
  },
  // serializa this.ligas (competição de cada divisão) — só dados, sem referências cruzadas
  serializarLigas(){
    if(!this.ligas) return null;
    const out={};
    Object.keys(this.ligas).forEach(d=>{
      const lg=this.ligas[d];
      out[d]={div:lg.div, indices:lg.indices, rodada:lg.rodada,
        grupos:lg.grupos, fase:lg.fase, mataMata:lg.mataMata,
        fixtures:lg.fixtures, stats:lg.stats};
    });
    return out;
  },

  // aplica um snapshot sobre os times já carregados do banco.
  // Valida ANTES de aplicar (Fase 1): save quebrado é rejeitado e o caller
  // decide o fallback (novaTemporada). Retorna {ok, motivo}.
  aplicarSnapshot(s){
    const v=this.validateSnapshot(s);
    if(!v.ok){
      // não aplica nada — deixa o estado atual intacto e avisa
      if(this.avisoFLK) this.avisoFLK('Save incompatível',
        `Não foi possível restaurar este save: ${v.motivo}. Começando uma temporada nova.`,'var(--loss)');
      return {ok:false, motivo:v.motivo};
    }
    if(v.aviso && this.setStatus) this.setStatus('saveStatus','info', v.motivo);
    this._saveCreatedAt = s.createdAt || new Date().toISOString();
    this.temporada=s.temporada||1;
    this.rodada=s.rodada||0; this.dia=s.dia||1; this.myTeam=s.myTeam||0;
    // v7: restaura a DIVISÃO de cada time ANTES de qualquer remontagem (pipeline)
    if(s.divisoesTime) s.divisoesTime.forEach((d,ti)=>{ if(this.teams[ti]) this.teams[ti].divisao=d; });
    this.stats=s.stats; this.resultados=s.resultados||[];
    this.histClube=Array.isArray(s.histClube)?s.histClube:[];   // A2
    this.objetivos=(s.objetivos&&s.objetivos.div)?s.objetivos:null;   // A3 (garantirObjetivos recria se faltar)
    this.carreira=(s.carreira&&typeof s.carreira==='object')?{titulos:s.carreira.titulos||0, acessos:s.carreira.acessos||0, estaduais:s.carreira.estaduais||0}:{titulos:0, acessos:0};   // C3
    this.opcoes=(s.opcoes&&typeof s.opcoes==='object')?{...this.OPCOES_PADRAO,...s.opcoes}:{...this.OPCOES_PADRAO};   // Bloco B
    this.itensUsuario=this.sanearItensUsuario(s.itensUsuario);   // v13 (saves ≤ v12 chegam vazios)
    this.bonus=this.sanearBonus(s.bonus);                          // v13: bônus recompensados (save antigo chega vazio)
    this.fixtures=s.fixtures||gerarFixtures(Math.max(this.teams.length,2));
    if(s.grupos!==undefined) this.grupos=s.grupos;
    if(s.fase) this.fase=s.fase;
    if(s.divisao){ this.divisao=s.divisao; this.formato=Competicao.formatoDe(s.divisao); }
    if(s.mataMata!==undefined) this.mataMata=s.mataMata;
    this.cfg=s.cfg||this.teams.map(t=>this.cfgInicial(t));
    // v7: confiança da diretoria + empréstimo
    this.confianca = (s.confianca!=null)? s.confianca : this.CONF_INICIAL;
    this.demitido = !!s.demitido;
    this.histConf = Array.isArray(s.histConf) ? s.histConf.filter(h=>h&&isFinite(+h.d)).slice(-12).map(h=>({t:+h.t||1,r:+h.r||0,d:+h.d,m:String(h.m||'').slice(0,80)})) : [];
    this.ultimato = (s.ultimato && isFinite(+s.ultimato.rodadaLimite)) ? {rodadaLimite:+s.ultimato.rodadaLimite, limiar:Math.max(0,Math.min(100,+s.ultimato.limiar||0)), temporada:+s.ultimato.temporada||1} : null;
    this._reuniaoFeita = !!s.reuniaoFeita;
    this.torcida = isFinite(+s.torcida) ? Math.max(0,Math.min(100,+s.torcida)) : this.TORCIDA_NEUTRA;
    this.emprestimo = s.emprestimo||null;
    this.leiloes = this.sanearLeiloes(s.leiloes);
    this.estadual = this.sanearEstadual(s.estadual);
    this.ofertasRecebidas = Array.isArray(s.ofertasRecebidas) ? s.ofertasRecebidas.filter(o=>o && isFinite(+o.pid) && this.teams[+o.de] && +o.valor>0)
      .map(o=>({pid:+o.pid, nome:String(o.nome||'').slice(0,40), de:+o.de, deNome:String(o.deNome||'').slice(0,40), valor:+o.valor, rodada:+o.rodada||0, avisada:true})) : [];
    // finanças
    if(s.saldos) s.saldos.forEach((v,ti)=>{ if(this.teams[ti]) this.teams[ti].saldo=v; });
    this.extrato=s.extrato||[]; this.ultimoMesPago=s.ultimoMesPago||0;
    // v9: forma recente por time (save v8 não tem → listas vazias)
    this.teams.forEach((t,ti)=>{ const f=Array.isArray(s.formaTimes)?s.formaTimes[ti]:null;
      t._notas5=Forma.sanearNotas(f&&f.n); t._forma5=Forma.sanearResultados(f&&f.r); });

    if((s.versao||4)>=6 && s.composicao && s.jogadoresById){
      // --- v6: recompõe elencos por pid (transferências persistem) ---
      // pool = todos os jogadores carregados do banco, indexados por pid
      const pool={};
      this.teams.forEach(t=>t.players.forEach(p=>{ pool[p.pid]=p; }));
      // v11: garotos da base gerados pelo jogo (não existem no banco)
      (Array.isArray(s.gerados)?s.gerados:[]).forEach(g=>{ const p=this.jogadorDeGerado(g); if(p) pool[p.pid]=p; });
      // reaplica estado por pid
      for(const pid in s.jogadoresById){
        const p=pool[pid], sp=s.jogadoresById[pid]; if(!p || !sp) continue;
        this.aplicarJogadorSave(p, sp);
      }
      // reconstrói cada elenco na ordem salva
      s.composicao.forEach((pids,ti)=>{
        const t=this.teams[ti]; if(!t) return;
        t.players=pids.map(pid=>pool[pid]).filter(Boolean);
      });
    } else {
      // --- retrocompat v4/v5: estado por posição dentro do time fixo ---
      if(s.jogadores) s.jogadores.forEach((arr,ti)=>{
        const t=this.teams[ti]; if(!t) return;
        const byNum={}; t.players.forEach(p=>byNum[p.numero]=p);
        arr.forEach(sp=>{ const p=byNum[sp.numero]; if(p){
          p.energia=sp.energia; p.gols=sp.gols; p.jogos=sp.jogos;
          if(sp.lesionado) p.lesionado=sp.lesionado; else delete p.lesionado;
          if(sp.attrs){
            p.attrs=sp.attrs;
            p.attrsDec=sp.attrsDec||Object.assign({},sp.attrs);
            p._ovInicialNat=sp.ovIni; p._growth=sp.growth; p._capAttr=sp.capAttr;
            p._mktFactor=sp.mkt!=null?sp.mkt:1.0;
            p._ancora=(sp.ovIni!=null && sp.capAttr!=null);
            if(sp.valor!=null) p.valor=sp.valor;
            Evolucao.recalcForca(p);
          }
        }});
      });
      if((s.versao||4)<5) this.teams.forEach(t=>t.players.forEach(p=>Evolucao.inicializar(p)));
    }
    // v7: restaura as ligas paralelas (competição de cada divisão)
    this.restaurarLigas(s);
    this.squadView=0; this.renderShell();
    return {ok:true};
  },
  // reconstrói this.ligas a partir do save (ou remonta do zero em saves antigos)
  restaurarLigas(s){
    if(s.ligas){
      this.ligas={};
      Object.keys(s.ligas).forEach(d=>{
        const lg=s.ligas[d];
        this.ligas[d]={div:lg.div, formato:Competicao.formatoDe(d),
          indices:lg.indices||this.indicesDaDivisao(d), rodada:lg.rodada||0,
          grupos:lg.grupos||null, fase:lg.fase||'pontos', mataMata:lg.mataMata||null,
          fixtures:lg.fixtures||[], stats:lg.stats||[]};
      });
      // religa a liga ativa (divisão do usuário) aos campos do motor ao vivo,
      // usando as MESMAS referências salvas (fixtures/stats/grupos/mataMata)
      const ativa=this.ligas[this.divisao];
      if(ativa){
        this._ligaAtiva=ativa;
        this.grupos=ativa.grupos; this.fase=ativa.fase; this.mataMata=ativa.mataMata;
        this.fixtures=ativa.fixtures;
        // this.stats indexado por índice GLOBAL; aponta p/ as linhas de cada liga
        this.stats=this.teams.map((t,i)=>({i,pts:0,j:0,v:0,e:0,d:0,gp:0,gc:0}));
        Object.values(this.ligas).forEach(lg=>lg.stats.forEach(st=>{ this.stats[st.i]=st; }));
      }
    } else {
      // save pré-v7: só a divisão do usuário existia — remonta as outras divisões
      this.montarTemporada();
    }
  },

  // salva no Supabase (auto após rodada + botão manual)
  // gzip nativo do navegador (CompressionStream) + base64 — sem biblioteca externa
  podeComprimir(){ return typeof CompressionStream==='function' && typeof DecompressionStream==='function'; },
  async comprimir(txt){
    const buf=await new Response(new Blob([txt]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
    const b=new Uint8Array(buf); let bin=''; const C=0x8000;
    for(let i=0;i<b.length;i+=C) bin+=String.fromCharCode.apply(null,b.subarray(i,i+C));
    return btoa(bin);
  },
  async descomprimir(b64){
    const bin=atob(b64), b=new Uint8Array(bin.length);
    for(let i=0;i<bin.length;i++) b[i]=bin.charCodeAt(i);
    return await new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
  },
  async salvarSupabase(silencioso){
    const meta={temporada:this.temporada||1, rodada:this.rodada, dia:this.dia, myTeam:this.myTeam};
    const okHud=()=>{ const hud=document.getElementById('saveHint');
      if(hud){ hud.textContent='✓ salvo'; setTimeout(()=>{if(hud)hud.textContent='';},2000); } };
    // convidado: salva neste dispositivo
    if(this.convidado){
      try{
        const estado=this.snapshot();
        const sig=await this.assinarSnapshot(estado);   // C1: assina o corpo do save
        // o snapshot tem ~8 MB (atributos de ~3 mil jogadores) e a cota do
        // localStorage é ~5 M caracteres → grava COMPRIMIDO (gzip nativo + base64)
        const env={clube:this.teams[this.myTeam]?.nome||'Carreira', ...meta, sig, updated_at:new Date().toISOString()};
        if(this.podeComprimir()) env.estadoZ=await this.comprimir(JSON.stringify(estado));
        else env.estado=estado;
        localStorage.setItem('flk_save_'+(this.slotAtual||1), JSON.stringify(env));
        this._falhaSaveAvisada=false;
        if(!silencioso) this.setStatus('saveStatus','ok','Salvo neste dispositivo.');
        okHud();
      }catch(e){
        if(!silencioso) this.setStatus('saveStatus','err','Falha ao salvar: '+e.message);
        // nunca falhar calado: avisa uma vez por sessão, mesmo no auto-save
        if(!this._falhaSaveAvisada){ this._falhaSaveAvisada=true;
          this.avisoFLK('Não deu pra salvar', 'O jogo não conseguiu salvar neste aparelho ('+this.esc(e.message)+'). Crie uma conta para salvar na nuvem, ou libere espaço do navegador.', 'var(--loss)', {fila:true}); }
      }
      return;
    }
    if(!this.sb || !this.userId){ if(!silencioso) this.setStatus('saveStatus','err','Você não está logado.'); return; }
    try{
      const estado=this.snapshot();
      const sig=await this.assinarSnapshot(estado);   // C1: assina o corpo do save
      // a coluna `estado` (jsonb) é o único container do save no banco: guardamos a
      // assinatura em _sig, FORA do objeto assinado (o _canonical ignora chaves extras
      // do envelope só se estiverem no topo do que foi assinado — por isso assinamos
      // `estado` ANTES de anexar _sig).
      const envelope={...estado, _sig:sig};
      const row={ user_id:this.userId, slot:String(this.slotAtual||1),
        temporada:meta.temporada, rodada:meta.rodada, dia:meta.dia, my_team:meta.myTeam,
        estado:envelope, updated_at:new Date().toISOString() };
      const {error}=await this.sb.from('game_save').upsert(row,{onConflict:'user_id,slot'});
      if(error) throw error;
      // subiu: a cópia do aparelho (se havia) ficou velha
      this.apagarPendente(this.userId, this.slotAtual||1);
      if(this._nuvemCaiu){ this._nuvemCaiu=false;
        this.avisoFLK('☁️ Nuvem de volta', 'A carreira que estava guardada neste aparelho já foi enviada pra nuvem.', 'var(--lemon)', {fila:true}); }
      if(!silencioso) this.setStatus('saveStatus','ok',`Salvo (rodada ${this.rodada}).`);
      okHud();
    }catch(e){
      Erros.registrar(e,'salvar na nuvem');
      // nuvem fora (pausada, sem internet): guarda NESTE aparelho pra não perder nada;
      // o próximo save que der certo manda pra nuvem e apaga a cópia.
      const local=await this.guardarPendente(this.userId, this.slotAtual||1, meta).catch(()=>false);
      if(!silencioso) this.setStatus('saveStatus', local?'info':'err',
        local?'Nuvem fora do ar — salvo neste aparelho. Envia sozinho quando ela voltar.':'Falha ao salvar: '+e.message);
      if(local) okHud();
      if(!this._nuvemCaiu){ this._nuvemCaiu=true;
        this.avisoFLK('☁️ Nuvem fora do ar',
          local ? 'Não conseguimos falar com o servidor agora. Pode seguir jogando: o jogo está salvando <b>neste aparelho</b> e manda pra nuvem sozinho quando ela voltar.'
                : 'Não conseguimos salvar nem na nuvem nem neste aparelho ('+this.esc(e.message||'erro')+'). Use ⚙️ → Baixar backup pra não perder o progresso.',
          local?'var(--lemon)':'var(--loss)', {fila:true}); }
    }
  },

  // ---------- cópia do save logado no aparelho (nuvem fora do ar) ----------
  // Chave por conta + slot. Mesmo formato do save do convidado (gzip + base64, assinado).
  _chavePendente(uid, slot){ return `catimba_pendente_${uid}_${slot}`; },
  async guardarPendente(uid, slot, meta){
    if(!uid || !this.podeComprimir()) return false;
    const estado=this.snapshot();
    const sig=await this.assinarSnapshot(estado);
    const env={clube:this.teams[this.myTeam]?.nome||'Carreira', ...meta, sig,
      updated_at:new Date().toISOString(), estadoZ:await this.comprimir(JSON.stringify(estado))};
    localStorage.setItem(this._chavePendente(uid,slot), JSON.stringify(env));
    return true;
  },
  lerPendentes(uid){
    const out={}; if(!uid) return out;
    [1,2,3].forEach(n=>{
      try{ const raw=localStorage.getItem(this._chavePendente(uid,n)); if(raw) out[n]=JSON.parse(raw); }catch(e){}
    });
    return out;
  },
  apagarPendente(uid, slot){ try{ if(uid) localStorage.removeItem(this._chavePendente(uid,slot)); }catch(e){} },

  async carregarSupabase(){
    // O load oficial é por slot (game_save por user_id+slot), feito no menu inicial.
    // Mantido só como atalho informativo na aba Dados.
    this.setStatus('saveStatus','info','Use o menu inicial (Carregar Jogo) para restaurar um slot salvo.');
  },

  // export/import JSON (backup local)
  exportSave(){
    const blob=new Blob([JSON.stringify(this.snapshot())],{type:'application/json'});
    const a=document.createElement('a'); a.href=URL.createObjectURL(blob);
    a.download=`flk-arena-t${this.temporada||1}-r${this.rodada}.json`; a.click(); URL.revokeObjectURL(a.href);
    this.setStatus('saveStatus','ok',`Backup exportado (rodada ${this.rodada}).`);
  },
  importSave(o){
    const r=this.aplicarSnapshot(o)||{ok:false,motivo:'desconhecido'};
    if(r.ok) this.setStatus('saveStatus','ok',`Backup carregado (rodada ${this.rodada}).`);
    else this.setStatus('saveStatus','err','Save inválido: '+r.motivo);
  },
};

/* navegação (uma vez): menu lateral, barra inferior, folha "Mais" */
['tabs','bottomBar','maisSheet'].forEach(id=>{ const n=document.getElementById(id); if(n) n.addEventListener('click',e=>{
  const b=e.target.closest('button[data-tab]'); if(b){ App.showTab(b.dataset.tab); window.scrollTo(0,0); return; }
  if(e.target.closest('[data-mais]')) document.getElementById('maisSheet').classList.remove('hidden');
  if(e.target.closest('[data-mais-cfg]')){ document.getElementById('maisSheet').classList.add('hidden'); App.abrirConfig(); }
  if(e.target.closest('[data-mais-menu]')){ document.getElementById('maisSheet').classList.add('hidden'); App.irMenuPrincipal(); }
  if(e.target.id==='maisSheet') e.target.classList.add('hidden');
}); });
(function(){
  const g=document.getElementById('btnConfig'); if(g) g.onclick=()=>App.abrirConfig();
  const m=document.getElementById('btnMenuPrincipal'); if(m) m.onclick=()=>App.irMenuPrincipal();
  const grid=document.getElementById('appGrid'), r=document.getElementById('btnRecolher');
  const K='catimba_menu_recolhido';
  try{ if(localStorage.getItem(K)==='1') grid.classList.add('side-min'); }catch(e){}
  if(r) r.onclick=()=>{ const on=grid.classList.toggle('side-min'); try{ localStorage.setItem(K,on?'1':'0'); }catch(e){} };
})();

try{ Erros.ligar(); }catch(e){}   // ambientes sem window de verdade (testes em VM)
App.boot();

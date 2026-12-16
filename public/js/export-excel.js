// export-excel.js — Export en vrai classeur Excel (.xlsx) avec un « Tableau Excel »
// (filtres, tri, lignes alternées) prêt à l'emploi : plus besoin de convertir un CSV.
// colonnes : [{ nom, type: "texte" | "nombre" | "date", largeur }] ; lignes : tableaux de valeurs.
export async function exporterTableauExcel({ nomFichier, feuille = "Données", titre = "", sousTitre = "", colonnes, lignes }) {
  if (!window.chargerLib) throw new Error("Chargeur de librairies absent.");
  const ExcelJS = await window.chargerLib("ExcelJS");
  const wb = new ExcelJS.Workbook();
  wb.creator = "Groupe Établières — Service Maintenance et Ménage";
  wb.created = new Date();
  const ws = wb.addWorksheet(feuille.slice(0, 31).replace(/[\\/?*[\]:]/g, " "), { views: [{ state: "frozen", ySplit: titre ? 4 : 1 }] });
  let ligneTable = 1;
  if (titre) {
    ws.getCell("A1").value = titre;
    ws.getCell("A1").font = { bold: true, size: 14, color: { argb: "FF0D2340" } };
    ws.getCell("A2").value = sousTitre || `Export du ${new Date().toLocaleDateString("fr-FR")} à ${new Date().toLocaleTimeString("fr-FR", { hour: "2-digit", minute: "2-digit" })}`;
    ws.getCell("A2").font = { italic: true, size: 10, color: { argb: "FF667085" } };
    ligneTable = 4;
  }
  const propre = (v, t) => {
    if (v === null || v === undefined || v === "") return null;
    if (t === "nombre") { const n = typeof v === "number" ? v : Number(String(v).replace(/\s/g, "").replace(",", ".")); return Number.isFinite(n) ? n : String(v); }
    if (t === "date" && v instanceof Date) return v;
    return String(v);
  };
  ws.addTable({
    name: "Tableau1",
    ref: `A${ligneTable}`,
    headerRow: true,
    style: { theme: "TableStyleMedium2", showRowStripes: true },
    columns: colonnes.map(c => ({ name: c.nom, filterButton: true })),
    rows: (lignes.length ? lignes : [colonnes.map(() => null)]).map(l => colonnes.map((c, i) => propre(l[i], c.type))),
  });
  colonnes.forEach((c, i) => {
    const col = ws.getColumn(i + 1);
    col.width = c.largeur || Math.min(60, Math.max(10, c.nom.length + 2, ...lignes.slice(0, 300).map(l => String(l[i] ?? "").length + 2)));
    if (c.type === "nombre") col.numFmt = "#,##0";
    if (c.type === "date") col.numFmt = "dd/mm/yyyy";
  });
  const buf = await wb.xlsx.writeBuffer();
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }));
  a.download = nomFichier.endsWith(".xlsx") ? nomFichier : nomFichier + ".xlsx";
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

import { computed, ref } from "vue";
import useHelpers from "../composables/useHelpers";

const rows: any = ref([]);
const filterByCodBarra = ref('');
const loadingState = ref( false );
const listProductos = ref({});
const modalSelectProducto = ref(false);
const sucursal_selected = ref('');

const columns: any = ref([
  { name: 'acciones', label: 'Quitar', align: 'left'  },
  { label: 'Codigo Barra', align: 'left', field: 'codigoBarra', name: 'codigoBarra' },
  // Los nombres de servicio pueden ser larguísimos: sin techo de ancho la
  // columna estira la tabla y obliga a hacer scroll horizontal para ver la
  // cantidad y el total. Con el max-width el texto salta de línea.
  { label: 'Producto', align: 'left', field: 'nombre', name: 'nombre',
    style: 'max-width: 340px; white-space: normal; word-break: break-word;',
    headerStyle: 'max-width: 340px' },
  { name: 'cantidad', label: 'Cantidad', align: 'center'},
  { name: 'iva', label: 'Aplica IVA', align: 'center' },
  { name: 'descuento', label: 'Descuento($)', align: 'center', field: 'descuento' },
  { label: 'Stock', align: 'center', field: 'stock', name: 'stock' },
  { name: 'pvm', label: 'Costo Neto', align: 'center' },
  { name: 'v_total', label: 'Valor Total', align: 'center', field: 'v_total' }
])

export const useProduct = () => {

  const iva_selected = ref(0);
  const { api, mostrarNotify, claim } = useHelpers();

  /**
   * Agrega un producto con la cantidad inicial del módulo. `cantidadGuardada` es
   * solo para las líneas de una proforma que se vuelve a abrir: no se toma de
   * `data` porque un producto quitado y vuelto a agregar conservaría la anterior.
   */
  const agregarAndValidarStock = ( data: any, modulo: string, cantidadGuardada?: number ) => {
    //VERIFICAR SI YA SE AGREGO ESTE ARTICULO
    const resultado = rows.value.some( (row: any) => row.id == data.id )
    if ( !resultado ) {
      if ( modulo !== 'proforma' && modulo !== 'compras' && data.stock <= 0 && data.tipo != 'Servicio')
        return mostrarNotify('negative', `No hay stock del articulo ${ data.nombre }`);

      let cantidad = 0;
      if (data.tipo == 'Servicio' || modulo == 'proforma'){
        cantidad = 1;
        data.v_total = data.pvp
      }
      else cantidad = 0;

      data.cantidad  = cantidad;
      data.v_total   = modulo == 'proforma' ? parseFloat(data.v_total) : 0;

      // Se respeta el descuento configurado en el producto; antes se pisaba
      // con 0 y el operador tenía que volver a escribirlo en cada comprobante.
      data.descuento = Number( data.descuento ) || 0;

      rows.value.unshift( data );

      if (cantidadGuardada) {
        data.cantidad = cantidadGuardada;
        recalcularLinea( data );
      }
      else if (data.tipo == 'Servicio') getSubtotalByProduct( data, 'ventas' )
    }
    else
      mostrarNotify('warning', 'Ya fue agregado este producto/servicio');

    filterByCodBarra.value = ''
  }

  const filterArticulo = async ( modulo: string ) => {
    if( filterByCodBarra.value.length == 0 )
      return mostrarNotify('warning', 'Ingresa el termino de busqueda');

    loadingState.value = true
    try {

      let headers = { 'company-id': claim.company.id };
      let { data } = await api.get(`/products/${ filterByCodBarra.value }`, { headers });

      data = data.filter( (x: any) => {
        if (modulo == 'compras' && x.tipo == 'Producto') return x
        if (modulo == 'venta') return x
      })

      if ( data.length > 1 ) {
        listProductos.value = {
          data,
          tipo: modulo
        };
        modalSelectProducto.value = true;
        return loadingState.value = false
      }

      //Verificar si se encontro el articulo
      if ( data.length === 0 ){
        mostrarNotify('warning', 'No se encontro el articulo...');
        return loadingState.value = false
      }else if (claim.roles[0] == 'ADMINISTRADOR' || claim.roles[0] == 'SUPER-ADMINISTRADOR') {
        if ( sucursal_selected.value !== data[0].sucursal_id.id ){
          mostrarNotify('warning', 'No se encontro el articulo...');
          return loadingState.value = false
        }
      }else{
        if ( claim.sucursales[0] !== data[0].sucursal_id.id ){
          mostrarNotify('warning', 'No se encontro el articulo...');
          return loadingState.value = false
        }
      }

      loadingState.value = false
      agregarAndValidarStock( data[0], modulo );
    } catch (error) {
      console.log(error)
      loadingState.value = false
    }
  }

  const quitarArticulo = ( articulo_id: string ) => {
    const indice = rows.value.findIndex( (row: any) => row.id == articulo_id )
    rows.value.splice(indice, 1);
  }

  const getValorIva = async() => {
    const { data: { iva: empresa_iva } } = await api.get(`/companies/get-iva/${ claim.company.id }`);

    if ( empresa_iva == '4' ) iva_selected.value = 15
    if ( empresa_iva == '3' ) iva_selected.value = 14
    if ( empresa_iva == '2' ) iva_selected.value = 12
  }

  /**
   * ICE de una línea: con `tarifa` es un porcentaje sobre `valorLinea` y con
   * `valor`, un monto fijo por unidad. En ventas y proformas `valorLinea` es el
   * valor con descuento (ver `valorVenta`).
   */
  const calcularIceLinea = ( row: any, valorLinea: number ) => {
    const valorIce = Number( row.valor_ice ?? 0 );

    if ( !row.ice || !row.tipo_ice || valorIce <= 0 ) return 0;

    return row.ice === 'tarifa'
      ? Math.round( valorLinea * valorIce ) / 100
      : Math.round( valorIce * ( parseInt( row.cantidad ) || 0 ) * 100 ) / 100;
  }

  // Misma regla que usa el backend al emitir: manda la tarifa del producto y, si
  // todavía no la tiene, el porcentaje global del comprobante.
  const tasaIvaLinea = ( row: any ) => Number( row.impuesto ) > 0
    ? Number( row.impuesto )
    : ( row.aplicaIva ? iva_selected.value : 0 );

  /** Redondea a 2 decimales (u otros), como el microservicio. */
  const redondear = ( valor: number, decimales = 2 ) => {
    const factor = 10 ** decimales;

    return Math.round( valor * factor ) / factor;
  }

  /**
   * Totales de ventas y proformas. Réplica exacta del cálculo del microservicio
   * (comprobantes/calculo-detalle.ts), también en el orden de las operaciones:
   * el ICE va sobre el valor con descuento, el total suma las líneas sin
   * redondear y se redondea una sola vez, y el IVA se redondea por tarifa.
   *
   * Tiene que coincidir al centavo: si no, el operador vería un total y el SRI
   * recibiría otro. El total puede diferir en 1 centavo de la suma de los demás
   * valores, igual que en el XML autorizado.
   */
  const valorVenta = computed(() => {
    const ivaPorTarifa: Record<string, number> = {};
    let subtotal = 0, descuento = 0, ice = 0, sinImpuestos = 0, impuestos = 0;

    rows.value.forEach( (row: any) => {
      const totalLinea = ( parseInt(row.cantidad) || 0 ) * ( parseFloat(row.pvp) || 0 );

      const descuentoLinea = Number(
        Math.min( Math.max( parseFloat(row.descuento) || 0, 0 ), totalLinea ).toFixed(2)
      );

      const tasaIva  = tasaIvaLinea( row );
      const iceLinea = calcularIceLinea( row, totalLinea - descuentoLinea );
      const base     = ( totalLinea - descuentoLinea ) + iceLinea;
      const ivaLinea = ( base * tasaIva ) / 100;

      subtotal  += totalLinea;
      descuento += descuentoLinea;
      ice       += iceLinea;

      sinImpuestos += base - iceLinea;
      impuestos    += ivaLinea + iceLinea;

      ivaPorTarifa[tasaIva] = ( ivaPorTarifa[tasaIva] ?? 0 ) + redondear( ivaLinea, 3 );
    })

    const iva = Object.values( ivaPorTarifa ).reduce( ( suma, valor ) => suma + redondear( valor ), 0 );

    return {
      subtotal:  redondear( subtotal ),
      iva:       redondear( iva ),
      ice:       redondear( ice ),
      descuento: redondear( descuento ),
      total:     redondear( sinImpuestos + impuestos )
    }
  })

  /** Totales de las compras. Las ventas y proformas usan `valorVenta`. */
  const valorFactura = computed(() => {
    let subtotal = 0, iva = 0, ice = 0, descuento = 0, total = 0;

    rows.value.forEach( (row: any) => {

      const subtotalLinea = parseFloat(row.v_total) || 0;

      const descuentoLinea = Math.min(
        Math.max( parseFloat(row.descuento) || 0, 0 ),
        subtotalLinea
      );

      descuento += descuentoLinea;

      const tasaIva  = tasaIvaLinea( row );
      const iceLinea = calcularIceLinea( row, subtotalLinea );

      // El ICE entra en la base del IVA: el SRI grava sobre (subtotal - desc + ICE).
      const baseIva = ( subtotalLinea - descuentoLinea ) + iceLinea;

      iva += ( baseIva * tasaIva ) / 100;
      ice += iceLinea;

      subtotal += subtotalLinea;
    })

    iva = Math.round(iva * 100) / 100;
    ice = Math.round(ice * 100) / 100;

    total = ( subtotal - descuento ) + ice + iva;

    return {
      subtotal:   formatearNumero(subtotal),
      iva:        formatearNumero(iva),
      ice:        formatearNumero(ice),
      descuento:  formatearNumero(descuento),
      total:      formatearNumero(total)
    }
  })

  const recalcularLinea = ( row: any, modulo: string = 'ventas' ) => {
    const cantidad = parseInt(row.cantidad) || 0;

    row.v_total = modulo == 'compras'
      ? cantidad * (parseFloat(row.precio_compra) || 0)
      : redondear( cantidad * (parseFloat(row.pvp) || 0) );
  }

  /** Al salir del campo se deja el número limpio y se recalcula. */
  const normalizarCampo = ( row: any, campo: string, modulo: string = 'ventas' ) => {
    const numero = parseFloat(row[campo]);
    row[campo] = isNaN(numero) || numero < 0 ? 0 : formatearNumero(numero);

    // Las ventas se guardan con cantidades enteras.
    if ( campo == 'cantidad' && modulo != 'compras' ) row.cantidad = Math.trunc( row.cantidad );

    recalcularLinea( row, modulo );
  }

  const getSubtotalByProduct = ( row: any, modulo: string = 'compras' ) => {
    if ( modulo == 'compras' )
      row.v_total = ( parseInt(row.cantidad) * parseFloat(( Math.floor( row.precio_compra * 100) / 100).toString()))
    else
      row.v_total = redondear(parseInt(row.cantidad) * parseFloat(row.pvp))

    row.pvp = formatearNumero(row.pvp)
  }

  const formatearNumero = (numero: any) => {
    let partes = numero.toString().split('.');
    let numeroFormateado = parseFloat(partes[0]);

    if (partes.length > 1) {
        numeroFormateado += parseFloat('.' + partes[1].substring(0, 2));
    } else {
        numeroFormateado += parseFloat('.00');
    }

    return parseFloat(numeroFormateado.toFixed(2));
  }

  getValorIva()

  return {
    agregarAndValidarStock,
    columns,
    claim,
    formatearNumero,
    filterArticulo,
    filterByCodBarra,
    loadingState,
    listProductos,
    modalSelectProducto,
    sucursal_selected,
    iva_selected,
    getSubtotalByProduct,
    recalcularLinea,
    normalizarCampo,
    quitarArticulo,
    redondear,
    valorFactura,
    valorVenta,
    rows
  }
}

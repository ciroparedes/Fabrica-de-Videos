#pragma once
#include <algorithm>
#include <cmath>
#include <stdexcept>

// Par cónico recto 1:1. Ambos ejes locales +Z apuntan hacia el vértice común.
// +X local apunta hacia la generatriz de paso, +Y completa la base dextrógira.
namespace conicos {
struct Par {
    static constexpr double pi=3.14159265358979323846, paso=pi/4, presion=.385;
    const int dientes;
    const double periodo, senoBase, cosBase, raiz, punta;
    explicit Par(int n=16):dientes(n),periodo(2*pi/n),
        senoBase(std::sin(paso)*std::cos(presion)),cosBase(std::sqrt(1-senoBase*senoBase)),
        raiz(paso-1.66/n),punta(paso+1.37/n){
        if(n<14 || n>22)throw std::invalid_argument("Usar de 14 a 22 dientes por corona");
    }
    // Al desenrollar un arco del cono base sobre la esfera unidad, la longitud
    // recorrida es senoBase por el azimut desenrollado. Continúa recto hasta el fondo.
    double involuta(double beta)const{
        double arco=std::acos(std::clamp(std::cos(beta)/cosBase,0.,1.));
        return arco/senoBase-std::atan2(std::sin(arco),senoBase*std::cos(arco));
    }
    double flanco(double beta)const{
        return periodo/4+involuta(paso)-involuta(beta);
    }
    double giro(double fase,bool salida)const{return salida?periodo/2-fase:fase;}
    struct Contacto{int diente; double beta;};
    Contacto toque(double fase,bool salida)const{
        // El punto de paso corre por un círculo máximo inclinado por el ángulo de presión.
        int i=int(std::round((fase+periodo/4)/periodo));
        double arco=(fase+periodo/4-i*periodo)*senoBase;
        double c=std::cos(paso)*(std::cos(arco)+(salida?1:-1)*std::sin(presion)*std::sin(arco));
        return {salida?i-1:-i,std::acos(c)};
    }
    struct Punto { double x,y,z; };
    static Punto rayo(double beta,double azimut){
        return {std::sin(beta)*std::cos(azimut),std::sin(beta)*std::sin(azimut),-std::cos(beta)};
    }
    Punto punto(double fase,bool salida)const{
        auto t=toque(fase,salida);
        return rayo(t.beta,giro(fase,salida)+t.diente*periodo+flanco(t.beta));
    }
};
}
